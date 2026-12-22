// Merged from several former test files: each keeps its tests under its own describe.
// Run: nsh test src/features/composer/dev/attachments-entry.test.tsx
import { Storage } from "nsh";
import { describe, expect, test } from "nsh/test";
import { createFixtureCore, fixtureIds, fixtureLink, fixtureTransport, FOLDERS } from "../../../core/fixtures";
import { until } from "../../../core/fixtures/test-helpers";
import { attachFolderPath, attachmentController, readClipboardImage } from "../attachments";
import { DRAFT_STORAGE_PREFIX, draftKey, resetComposerDrafts, sessionDraft, draftForAttachment } from "../draft";
import { addToChatCommand } from "../../../app";
import { addToChat, registerAddToChat } from "../add-to-chat";
import { createFolderFileDragPayload } from "../folder-drag";
import { editingTextEntry, toast } from "../../../ui";

describe("attachments.test", () => {
  async function ready() {
    const core = createFixtureCore({ streamDelayMs: 1, offlineHost: false });
    const host = core.host("local")!;
    await until(() => host.phase() === "ready", "the fixture host to sync");
    return { core, host };
  }

  const paste = (files: File[], uris: string[] = []) => ({ text: "", html: "", files, tooLarge: [], uris });

  test("Paste image: an empty clipboard is never read; an image becomes a selection", async () => {
    let reads = 0;
    const empty = { hasImage: async () => false, readImage: async () => { reads += 1; return null; } };
    expect(await readClipboardImage(empty)).toBe(null);
    expect(reads).toBe(0);
    // A 1 × 1 PNG, as NSH's readImage hands one over: a URL fetch reads.
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    const held = { hasImage: async () => true, readImage: async () => { reads += 1; return { url: png, size: { width: 1, height: 1 } }; } };
    const image = await readClipboardImage(held);
    expect(reads).toBe(1);
    expect(image?.fileName).toBe("clipboard.png");
    expect(image?.mimeType).toBe("image/png");
    const bytes = await image!.readBytes(1024);
    expect(image?.byteSize).toBe(bytes.length);
    expect(Array.from(bytes.slice(1, 4))).toEqual([0x50, 0x4e, 0x47]);
  });

  test("a small paste is inlined; a file over 256 KiB is uploaded and sent by its host path", async () => {
    const { core, host } = await ready();
    const draft = sessionDraft("local", fixtureIds.idle, async () => undefined);
    await draft.ready;
    const attachments = attachmentController({ draft, host: () => host, disabled: () => false });
    attachments.paste(paste([new File(["hello"], "note.txt", { type: "text/plain" })]), "desktop");
    await until(() => draft.files().length === 1, "the inlined file");
    expect(draft.files()[0]!.part.uri.startsWith("data:")).toBe(true);
    expect(fixtureTransport(core).uploads.length).toBe(0);

    attachments.paste(paste([new File([new Uint8Array(300 * 1024)], "big.bin", { type: "application/octet-stream" })]), "desktop");
    await until(() => draft.files().length === 2, "the uploaded file");
    const uploaded = draft.files()[1]!;
    expect(fixtureTransport(core).uploads.map((upload) => upload.fileName)).toEqual(["big.bin"]);
    expect(uploaded.part.uri.startsWith("file:///")).toBe(true);
    expect(uploaded.hostId).toBe("local");
    expect(uploaded.size).toBe(300 * 1024);

    // A copied local file is read on this device and prepared like a picked file: small, it is
    // inlined with its bytes (never by its path alone, which a remote host cannot read).
    const withReader = attachmentController({
      draft,
      host: () => host,
      disabled: () => false,
      statLocalFile: async (path: string) => ({ isFile: () => true, isDirectory: () => false, size: `bytes of ${path}`.length }),
      readLocalFile: async (path) => new TextEncoder().encode(`bytes of ${path}`),
    });
    withReader.paste(paste([], ["file:///Users/demo/code/notes.md"]), "desktop");
    await until(() => draft.files().length === 3, "the read local file");
    const local = draft.files()[2]!;
    expect(local.name).toBe("notes.md");
    expect(local.part.uri.startsWith("data:")).toBe(true);
    expect(decodeURIComponent(atob(local.part.uri.split(",")[1] ?? ""))).toBe("bytes of /Users/demo/code/notes.md");
    expect(fixtureTransport(core).uploads.map((upload) => upload.fileName)).toEqual(["big.bin"]);
    resetComposerDrafts();
    core.dispose();
  });

  test("a selection past the 4 MiB budget is refused as the draft's attachment error", async () => {
    const { core, host } = await ready();
    const draft = sessionDraft("local", fixtureIds.working, async () => undefined);
    await draft.ready;
    const attachments = attachmentController({ draft, host: () => host, disabled: () => false });
    attachments.paste(paste([new File([new Uint8Array(5 * 1024 * 1024)], "huge.bin")]), "desktop");
    await until(() => draft.attachmentError() !== undefined, "the attachment error");
    expect(String((draft.attachmentError() as Error).message)).toContain("Attachments are limited to 4 MiB per prompt");
    expect(draft.files().length).toBe(0);
    expect(fixtureTransport(core).uploads.length).toBe(0);
    resetComposerDrafts();
    core.dispose();
  });

  test("a dropped web file is inlined like a paste", async () => {
    const { core, host } = await ready();
    const draft = sessionDraft("local", fixtureIds.idle, async () => undefined);
    await draft.ready;
    const attachments = attachmentController({ draft, host: () => host, disabled: () => false });
    const beforeCount = draft.files().length;
    const file = new File(["hello"], "note.txt", { type: "text/plain" });
    attachments.drop({ uris: [], files: [{ file, name: "note.txt", type: "text/plain", size: 5, status: "read" }] });
    await until(() => draft.files().length === beforeCount + 1, "the dropped file", 10_000);
    expect(draft.files()[0]!.part.uri.startsWith("data:")).toBe(true);
    expect(draft.files()[0]!.name).toBe("note.txt");
    resetComposerDrafts();
    core.dispose();
  });

  test("a dropped folder attaches by its path where the host is this machine; elsewhere it is left out and the files stay", async () => {
    const core = createFixtureCore({ streamDelayMs: 1 });
    const host = core.host("local")!;
    const remote = core.host("buildbox")!;
    await until(() => host.phase() === "ready" && remote.connectionEpoch() > 0, "the fixture hosts to sync");
    fixtureLink(core, "buildbox").setStatus("online");
    expect([host.isLocal(), remote.isLocal()]).toEqual([true, false]);
    const dropOn = async (target: typeof host, sessionID: string) => {
      const draft = sessionDraft(target.id, sessionID, async () => undefined);
      await draft.ready;
      const attachments = attachmentController({
        draft,
        host: () => target,
        disabled: () => false,
        statLocalFile: async (path: string) => ({ isFile: () => !path.endsWith("notes"), isDirectory: () => path.endsWith("notes"), size: 3 }),
        readLocalFile: async () => new TextEncoder().encode("abc"),
      });
      attachments.drop({ uris: ["file:///Users/demo/notes", "file:///Users/demo/a.txt"], files: [] });
      await until(() => !attachments.busy() && (draft.files().length > 0 || draft.attachmentError() !== undefined), "the drop", 10_000);
      return { files: draft.files().map((file) => file.name), error: (draft.attachmentError() as Error | undefined)?.message };
    };
    expect(await dropOn(host, fixtureIds.done)).toEqual({ files: ["a.txt", "notes"], error: undefined });
    expect(await dropOn(remote, "ses_fx_remote_drop")).toEqual({
      files: ["a.txt"],
      error: "A folder can be attached only to a chat on this machine, so notes was left out.",
    });
    resetComposerDrafts();
    core.dispose();
  });

  // Headless runs render no canvas, as a device that cannot decode the image: it is refused, never sent as it is.
  test("an image of a type the system does not know is typed by its name, and refused when it cannot be converted", async () => {
    const { core, host } = await ready();
    const draft = sessionDraft("local", "ses_fx_unreadable_image", async () => undefined);
    await draft.ready;
    const attachments = attachmentController({ draft, host: () => host, disabled: () => false });
    attachments.paste(paste([new File([new Uint8Array([66, 77])], "scan.bmp", { type: "application/octet-stream" })]), "desktop");
    await until(() => !attachments.busy() && (draft.files().length > 0 || draft.attachmentError() !== undefined), "the paste");
    expect([draft.files().map((file) => file.mimeType), (draft.attachmentError() as Error | undefined)?.message]).toEqual([
      [],
      "scan.bmp can't be attached: models read PNG, JPEG, GIF and WebP images, and this device could not convert it.",
    ]);
    resetComposerDrafts();
    core.dispose();
  });

  test("a file the system reports as too large is refused, dropped or pasted, with nothing attached", async () => {
    const { core, host } = await ready();
    const draft = sessionDraft("local", fixtureIds.idle, async () => undefined);
    await draft.ready;
    const attachments = attachmentController({ draft, host: () => host, disabled: () => false });
    const message = () => String((draft.attachmentError() as Error | undefined)?.message);
    const before = draft.files().length;
    attachments.drop({ uris: [], files: [{ file: null, name: "movie.mov", type: "video/quicktime", size: 900 * 1024 * 1024, status: "tooLarge" }] });
    expect(message()).toBe("movie.mov is too large. Attachments are limited to 4 MiB per prompt. Choose smaller files or add fewer attachments.");
    draft.setAttachmentError(undefined);
    attachments.paste({ ...paste([]), tooLarge: [{ name: "scan.pdf", type: "application/pdf", size: 50 * 1024 * 1024 }] }, "desktop");
    expect(message()).toContain("scan.pdf is too large");
    expect(draft.files().length).toBe(before);
    expect(fixtureTransport(core).uploads.length).toBe(0);
    resetComposerDrafts();
    core.dispose();
  });

  test("on a phone a pasted image the editor cannot take is a toast, not the draft's error", async () => {
    const { core, host } = await ready();
    const draft = sessionDraft("local", fixtureIds.idle, async () => undefined);
    await draft.ready;
    const attachments = attachmentController({ draft, host: () => host, disabled: () => false });
    toast.dismiss();
    const before = draft.files().length;
    attachments.paste(paste([new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" })]), "native");
    expect(toast.current()?.message).toBe("Unsupported pasted image 'logo.svg'.");
    expect(draft.attachmentError()).toBeUndefined();
    expect(draft.files().length).toBe(before);
    attachments.paste({ ...paste([]), tooLarge: [{ name: "raw.tiff", type: "image/tiff", size: 30 * 1024 * 1024 }] }, "native");
    expect(String(toast.current()?.message)).toContain("raw.tiff is too large");
    expect(draft.attachmentError()).toBeUndefined();
    toast.dismiss();
    resetComposerDrafts();
    core.dispose();
  });

  test("a drop while the composer cannot accept is a no-op", async () => {
    const { core, host } = await ready();
    const draft = sessionDraft("local", fixtureIds.idle, async () => undefined);
    await draft.ready;
    const attachments = attachmentController({ draft, host: () => host, disabled: () => false });
    expect(attachments.canDrop()).toBe(true);
    const blocked = attachmentController({ draft, host: () => host, disabled: () => true });
    expect(blocked.canDrop()).toBe(false);
    const file = new File(["hello"], "note.txt", { type: "text/plain" });
    const before = draft.files().length;
    blocked.drop({ uris: [], files: [{ file, name: "note.txt", type: "text/plain", size: 5, status: "read" }] });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(draft.files().length).toBe(before);
    resetComposerDrafts();
    core.dispose();
  });
  test("a pasted local file over the inline limit is uploaded like a picked file, within the budget", async () => {
    const { core, host } = await ready();
    const draft = sessionDraft("local", fixtureIds.idle, async () => undefined);
    await draft.ready;
    const attachments = attachmentController({
      draft,
      host: () => host,
      disabled: () => false,
      statLocalFile: async () => ({ isFile: () => true, isDirectory: () => false, size: 300 * 1024 }),
      readLocalFile: async () => new Uint8Array(300 * 1024),
    });
    const before = draft.files().length;
    attachments.paste(paste([], ["file:///Users/demo/code/big-copy.bin"]), "desktop");
    await until(() => draft.files().length === before + 1, "the uploaded local file");
    expect(fixtureTransport(core).uploads.map((upload) => upload.fileName)).toEqual(["big-copy.bin"]);
    const uploaded = draft.files().at(-1)!;
    expect(uploaded.part.uri.startsWith("file:///")).toBe(true);
    expect(uploaded.size).toBe(300 * 1024);
    resetComposerDrafts();
    core.dispose();
  });

  test("a connection lost after the pick loses no file: the small ones attach and a failed upload says which", async () => {
    const { core, host } = await ready();
    resetComposerDrafts();
    await Storage.removeItem(DRAFT_STORAGE_PREFIX + draftKey("local", fixtureIds.readyToReview));
    const draft = sessionDraft("local", fixtureIds.readyToReview, async () => undefined);
    await draft.ready;
    let offline = false;
    fixtureTransport(core).uploadFile = async () => {
      throw new Error("Daemon client is disconnected");
    };
    const attachments = attachmentController({
      draft,
      host: () => host,
      disabled: () => offline,
      // The connection goes while the choice is looked up, as it does while a picker is up.
      statLocalFile: async (path: string) => {
        offline = true;
        return { isFile: () => true, isDirectory: () => false, size: path.endsWith(".bin") ? 300 * 1024 : 3 };
      },
      readLocalFile: async (path) => new Uint8Array(path.endsWith(".bin") ? 300 * 1024 : 3),
    });
    attachments.paste(paste([], ["file:///Users/demo/small.txt", "file:///Users/demo/big.bin"]), "desktop");
    await until(() => draft.attachmentError() !== undefined, "the upload error");
    expect(draft.files().map((file) => file.name)).toEqual(["small.txt"]);
    expect((draft.attachmentError() as Error).message).toBe("Could not upload big.bin: Daemon client is disconnected");
    // Already offline, a pasted small file still attaches.
    attachments.paste(paste([new File(["hi"], "note.txt", { type: "text/plain" })]), "desktop");
    await until(() => draft.files().length === 2, "the file pasted offline");
    resetComposerDrafts();
    core.dispose();
  });

  for (const [path, stat, expected] of [
    ["socket", { isFile: () => false, isDirectory: () => false, size: 0 }, "socket is not a file"],
    ["oversize.bin", { isFile: () => true, isDirectory: () => false, size: 65 * 1024 * 1024 }, "Attachments are limited to 4 MiB per prompt"],
  ] as const) {
    test(`pasting ${path} is rejected before reading local bytes`, async () => {
      const { core, host } = await ready();
      const draft = sessionDraft("local", fixtureIds.working, async () => undefined);
      await draft.ready;
      let reads = 0;
      const attachments = attachmentController({
        draft,
        host: () => host,
        disabled: () => false,
        statLocalFile: async () => stat,
        readLocalFile: async () => {
          reads++;
          throw new Error("The file should not have been read");
        },
      });
      attachments.paste(paste([], [`file:///Users/demo/${path}`]), "desktop");
      await until(() => draft.attachmentError() !== undefined, "the attachment error");
      expect((draft.attachmentError() as Error).message).toContain(expected);
      expect(reads).toBe(0);
      resetComposerDrafts();
      core.dispose();
    });
  }

  test("pasting malformed or remote file URLs ignores them and only stats the decoded local path", async () => {
    const { core, host } = await ready();
    const draft = sessionDraft("local", fixtureIds.working, async () => undefined);
    await draft.ready;
    const statPaths: string[] = [];
    const readPaths: string[] = [];
    const attachments = attachmentController({
      draft,
      host: () => host,
      disabled: () => false,
      statLocalFile: async (path: string) => {
        statPaths.push(path);
        return { isFile: () => true, isDirectory: () => false, size: 3 };
      },
      readLocalFile: async (path) => {
        readPaths.push(path);
        return new Uint8Array([1, 2, 3]);
      },
    });
    attachments.paste(paste([], [
      "file://remote.example/notes.txt",
      "file:/Users/demo/relative.txt",
      "file:///Users/demo/%GG",
      "file:///Users/demo/hello%20world.txt",
    ]), "desktop");
    await until(() => draft.files().some((file) => file.name === "hello world.txt"), "the decoded local file");
    expect(statPaths).toEqual(["/Users/demo/hello world.txt"]);
    expect(readPaths).toEqual(statPaths);
    expect(draft.attachmentError()).toBe(undefined);
    resetComposerDrafts();
    core.dispose();
  });
});

describe("add-to-chat.test", () => {
  async function ready() {
    const core = createFixtureCore({ streamDelayMs: 1, offlineHost: false });
    const host = core.host("local")!;
    await until(() => host.phase() === "ready", "the fixture host to sync");
    return core;
  }

  const decode = (uri: string) => new TextDecoder().decode(Uint8Array.from(atob(uri.slice(uri.indexOf(",") + 1)), (char) => char.charCodeAt(0)));

  // The attachments describe above shares this process: clear the session's saved draft so no
  // checkpoint it wrote is restored here (standalone, this file started with empty storage).
  async function clearDraft(hostId: string, sessionId: string) {
    resetComposerDrafts();
    await Storage.removeItem(DRAFT_STORAGE_PREFIX + draftKey(hostId, sessionId));
  }

  test("a line range goes to an unmounted session's draft, and the composer that opens keeps it", async () => {
    const core = await ready();
    const remove = registerAddToChat(core);
    await clearDraft("local", fixtureIds.idle);
    const session = { hostId: "local", sessionId: fixtureIds.idle };
    expect(addToChatCommand.available()).toBe(true);
    expect(
      addToChatCommand.run({ session, folder: FOLDERS.harbor, path: "src/dispatch/backoff.ts", selection: { kind: "line_range", startLine: 2, endLine: 3 } }),
    ).toBe(true);
    const draft = draftForAttachment(session.hostId, session.sessionId);
    await until(() => draft.files().length === 1, "the attachment");
    const [file] = draft.files();
    expect(file!.subtitle).toBe("src/dispatch/backoff.ts · 2-3");
    expect(file!.part.name).toBe("src/dispatch/backoff.ts · 2-3");
    expect(decode(file!.part.uri)).toBe("  return Math.min(30_000, 2 ** attempt * 100);\n}");
    // Mounting the composer reuses the draft (its prompt replaces the placeholder one).
    expect(sessionDraft(session.hostId, session.sessionId, async () => undefined)).toBe(draft);
    expect(draft.files().length).toBe(1);
    remove();
    expect(addToChatCommand.available()).toBe(false);
    resetComposerDrafts();
    core.dispose();
  });

  test("a missing file shows as the draft's attachment error; an unknown host is refused", async () => {
    const core = await ready();
    // Another session: the first test's draft stays saved in Storage.
    await clearDraft("local", fixtureIds.working);
    const session = { hostId: "local", sessionId: fixtureIds.working };
    expect(addToChat(core, { session, folder: FOLDERS.harbor, path: "nope.ts", selection: { kind: "whole_file" } })).toBe(true);
    const draft = draftForAttachment(session.hostId, session.sessionId);
    await until(() => draft.attachmentError() !== undefined, "the attachment error");
    expect(String((draft.attachmentError() as Error).message)).toContain("does not exist");
    expect(draft.files().length).toBe(0);
    expect(addToChat(core, { session: { hostId: "elsewhere", sessionId: "x" }, folder: FOLDERS.harbor, path: "README.md", selection: { kind: "whole_file" } })).toBe(false);
    resetComposerDrafts();
    core.dispose();
  });
});

describe("attach-path.test", () => {
  test("a path from the completion list attaches a folder by its path and a file by its content; no folder, nothing; a missing file is the draft's error", async () => {
    const core = createFixtureCore({ streamDelayMs: 1, offlineHost: false });
    const host = core.host("local")!;
    await until(() => host.phase() === "ready", "the fixture host to sync");
    resetComposerDrafts();
    await Storage.removeItem(DRAFT_STORAGE_PREFIX + draftKey("local", fixtureIds.readyToReview));
    const draft = draftForAttachment("local", fixtureIds.readyToReview);
    let directory: string | null = FOLDERS.harbor;
    const attach = attachFolderPath({ draft, host: () => host, directory: () => directory });

    attach("src/dispatch", "directory");
    expect(draft.files().map((file) => [file.name, file.part.name])).toEqual([["src/dispatch", "src/dispatch"]]);
    expect(draft.files()[0]!.part.uri).toBe(`file://${FOLDERS.harbor}/src/dispatch`);

    attach("src/dispatch/backoff.ts", "file");
    await until(() => draft.files().length === 2, "the file");
    expect(draft.files()[1]!.name).toBe("backoff.ts");

    attach("nope.ts", "file");
    await until(() => draft.attachmentError() !== undefined, "the attachment error");
    expect(String((draft.attachmentError() as Error).message)).toContain("does not exist");
    expect(draft.files().length).toBe(2);

    draft.setAttachmentError(undefined);
    directory = null;
    attach("src/dispatch/other", "directory");
    attach("src/dispatch/other.ts", "file");
    expect(draft.files().length).toBe(2);
    expect(draft.attachmentError()).toBeUndefined();
    resetComposerDrafts();
    core.dispose();
  });
});

describe("text-entry.test", () => {
  test("editing text entry: sentences and autocorrect on iOS and Android; none and off on the Mac and the web", () => {
    expect(editingTextEntry(true)).toEqual({ autoCapitalize: "sentences", autoCorrect: true });
    expect(editingTextEntry(false)).toEqual({ autoCapitalize: "none", autoCorrect: false });
  });
});

describe("held-send.test", () => {
  /** The fixture's folder reads wait until `release`. */
  function slowReads(core: ReturnType<typeof createFixtureCore>) {
    const transport = fixtureTransport(core);
    const readFile = transport.readFile.bind(transport);
    let release: () => void = () => {};
    let gate = Promise.resolve();
    transport.readFile = async (...args: Parameters<typeof readFile>) => {
      await gate;
      return readFile(...args);
    };
    return {
      hold: () => (gate = new Promise<void>((resolve) => (release = resolve))),
      release: () => release(),
    };
  }

  test("nothing sends while a file is still being read: @ mention, Add to chat, a Files-tree drag", async () => {
    const core = createFixtureCore({ streamDelayMs: 1, offlineHost: false });
    const host = core.host("local")!;
    await until(() => host.phase() === "ready", "the fixture host to sync");
    resetComposerDrafts();
    await Storage.removeItem(DRAFT_STORAGE_PREFIX + draftKey("local", fixtureIds.readyToReview));
    const reads = slowReads(core);
    const sent: { text: string; files: number }[] = [];
    const draft = sessionDraft("local", fixtureIds.readyToReview, async (input) => void sent.push({ text: input.text, files: input.files.length }));
    await draft.ready;
    draft.setWritable(true);
    const attachments = attachmentController({ draft, host: () => host, disabled: () => false, directory: () => FOLDERS.harbor });
    const paths = [
      () => attachFolderPath({ draft, host: () => host, directory: () => FOLDERS.harbor })("src/dispatch/backoff.ts", "file"),
      () => void addToChat(core, { session: { hostId: "local", sessionId: fixtureIds.readyToReview }, folder: FOLDERS.harbor, path: "src/dispatch/backoff.ts", selection: { kind: "whole_file" } }),
      () => attachments.drop({ uris: [], files: [], folderFiles: [createFolderFileDragPayload({ serverId: "local", folderId: FOLDERS.harbor, path: "src/dispatch/backoff.ts" })] }),
    ];
    for (const attach of paths) {
      draft.setText("look at this");
      reads.hold();
      attach();
      expect(draft.canSend()).toBe(false);
      expect(await draft.send()).toBe(false);
      reads.release();
      await until(() => draft.canSend(), "the read");
      expect(await draft.send()).toBe(true);
    }
    expect(sent).toEqual(paths.map(() => ({ text: "look at this", files: 1 })));
    resetComposerDrafts();
    core.dispose();
  });
});
