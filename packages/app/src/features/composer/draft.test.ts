// Merged from several smaller test files: each former file keeps its tests under its own describe.
// Run: nsh test src/features/composer/draft.test.ts
import { computed, effect, Storage } from "nsh";
import { describe, expect, test } from "nsh/test";
import { preparePromptFiles } from "../../core/model/prompt-files";
import { createFixtureCore, fixtureIds } from "../../core/fixtures";
import { DRAFT_STORAGE_PREFIX, draftKey, useDeletedSessionDrafts, newSessionDraft, openComposerDraft, resetComposerDrafts, sessionDraft, useDraftImages, type Admit } from "./draft";
import { fileDraftImages, type DraftImageFiles, dataUriBytes, imageFileName, isRefused } from "./draft-images";

describe("draft-checkpoint.test", () => {
  const refuse: Admit = async () => {
    throw new Error("not sent");
  };

  async function image(bytes: number) {
    const data = Uint8Array.from({ length: bytes }, (_, index) => (index * 7919 + (index >> 8)) & 255);
    const [prepared] = await preparePromptFiles(
      [{ fileName: "shot.png", mimeType: "image/png", readBytes: async () => data }],
      async ({ fileName }) => ({ path: "/Users/dev/uploads/" + fileName }),
    );
    return prepared!;
  }

  test("a checkpoint with a 256 KiB image keeps its data once", async () => {
    const key = "n25-inline";
    const draft = openComposerDraft({ sessionID: "ses_n25_inline", draftKey: key, prompt: refuse });
    await draft.flush();
    draft.addFiles([await image(256 * 1024)]);
    await draft.flush();
    const raw = await Storage.getItem(DRAFT_STORAGE_PREFIX + key);
    expect(raw).not.toBe(null);
    expect(raw!.length).toBeLessThan(400 * 1024);
    resetComposerDrafts();
    await Storage.removeItem(DRAFT_STORAGE_PREFIX + key);
  });

  test("a restored small image keeps its preview from its data", async () => {
    const key = "n25-restore";
    const first = openComposerDraft({ sessionID: "ses_n25_restore", draftKey: key, prompt: refuse });
    await first.flush();
    first.addFiles([await image(64 * 1024)]);
    await first.flush();
    resetComposerDrafts();
    const restored = openComposerDraft({ sessionID: "ses_n25_restore", draftKey: key, prompt: refuse });
    await restored.flush();
    const [file] = restored.files();
    expect(file?.previewUri).toBe(file?.part.uri);
    resetComposerDrafts();
    await Storage.removeItem(DRAFT_STORAGE_PREFIX + key);
  });

  // ---- the large image's file (draft-images.ts) ----

  const NAME = (id: string) => encodeURIComponent(id);

  /** An in-memory data folder: bytes by path, with the errors `fs` gives for a missing file. */
  function memoryFolder(options: { stuck?: boolean; refuse?: string } = {}) {
    const files = new Map<string, Uint8Array>();
    const dirs = new Set<string>();
    const enoent = () => Object.assign(new Error("no such file"), { code: "ENOENT" });
    const refused = () => Object.assign(new Error("refused"), { code: options.refuse });
    const fake = {
      mkdir: async (path: string) => {
        if (options.refuse) throw refused();
        dirs.add(path);
      },
      writeFile: async (path: string, data: string | Uint8Array) => {
        if (options.refuse) throw refused();
        if (options.stuck) return new Promise<void>(() => {});
        files.set(path, typeof data === "string" ? new TextEncoder().encode(data) : data);
      },
      readFile: async (path: string) => {
        if (options.refuse) throw refused();
        const found = files.get(path);
        if (!found) throw enoent();
        return found;
      },
      readdir: async (path: string) => {
        if (options.refuse) throw refused();
        if (!dirs.has(path)) throw enoent();
        return [...files.keys()].filter((key) => key.startsWith(path + "/")).map((key) => key.slice(path.length + 1));
      },
      unlink: async (path: string) => {
        if (!files.delete(path)) throw enoent();
      },
    };
    const names = () => [...files.keys()].map((key) => key.slice("/data/draft-images/".length)).sort();
    return { files, names, images: fileDraftImages({ dir: "/data/draft-images", files: fake as unknown as DraftImageFiles }), dirs };
  }

  async function until(done: () => boolean | Promise<boolean>, what: string) {
    for (let i = 0; i < 400; i++) {
      if (await done()) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("timed out waiting for " + what);
  }

  const stored = async (key: string) => (await Storage.getItem(DRAFT_STORAGE_PREFIX + key)) ?? "";

  test("a 1 MiB image comes back after a restart with its preview, and the checkpoint stays small", async () => {
    const folder = memoryFolder();
    useDraftImages(folder.images);
    const key = "n25-restart";
    const draft = openComposerDraft({ sessionID: "ses_n25_restart", draftKey: key, prompt: refuse });
    await draft.flush();
    const file = await image(1024 * 1024);
    draft.addFiles([file]);
    await draft.flush();
    expect(folder.names()).toEqual([NAME(file.id)]);
    expect((await stored(key)).length).toBeLessThan(4 * 1024);
    expect(await stored(key)).toContain(`"previewFile":"${NAME(file.id)}"`);
    // The restart: nothing of the first draft is live.
    resetComposerDrafts();
    const restored = openComposerDraft({ sessionID: "ses_n25_restart", draftKey: key, prompt: refuse });
    await restored.ready;
    expect(restored.files().map((each) => each.id)).toEqual([file.id]);
    await until(() => !!restored.files()[0]?.previewUri, "the preview");
    expect(restored.files()[0]!.previewUri!.length).toBeLessThan(200);
    resetComposerDrafts();
    useDraftImages(undefined);
    await Storage.removeItem(DRAFT_STORAGE_PREFIX + key);
  });

  test("a small file that is no image comes back after a restart as a file, with no preview", async () => {
    useDraftImages(memoryFolder().images);
    const key = "restored-text-file";
    const draft = openComposerDraft({ sessionID: "ses_restored_file", draftKey: key, prompt: refuse });
    await draft.flush();
    const [file] = await preparePromptFiles(
      [{ fileName: "report.txt", mimeType: "text/plain", readBytes: async () => new TextEncoder().encode("hello") }],
      async ({ fileName }) => ({ path: "/uploads/" + fileName }),
    );
    draft.addFiles([file!]);
    await draft.flush();
    resetComposerDrafts();
    const restored = openComposerDraft({ sessionID: "ses_restored_file", draftKey: key, prompt: refuse });
    await restored.ready;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(restored.files().map((each) => [each.name, each.part.uri, each.previewUri])).toEqual([["report.txt", file!.part.uri, undefined]]);
    resetComposerDrafts();
    useDraftImages(undefined);
    await Storage.removeItem(DRAFT_STORAGE_PREFIX + key);
  });

  test("once the image is in its file the draft no longer holds its data URI", async () => {
    useDraftImages(memoryFolder().images);
    const key = "n25-memory";
    const draft = openComposerDraft({ sessionID: "ses_n25_memory", draftKey: key, prompt: refuse });
    await draft.flush();
    const file = await image(1024 * 1024);
    expect(file.previewUri!.length).toBeGreaterThan(1_000_000);
    draft.addFiles([file]);
    await draft.flush();
    await until(() => (draft.files()[0]?.previewUri?.length ?? Infinity) < 200, "the short preview URL");
    resetComposerDrafts();
    useDraftImages(undefined);
    await Storage.removeItem(DRAFT_STORAGE_PREFIX + key);
  });

  test("typing is not held up by the image's file", async () => {
    useDraftImages(memoryFolder({ stuck: true }).images);
    const key = "n25-typing";
    const draft = openComposerDraft({ sessionID: "ses_n25_typing", draftKey: key, prompt: refuse });
    await draft.ready;
    draft.addFiles([await image(1024 * 1024)]);
    draft.setText("typed while the file is still being written");
    await until(async () => (await stored(key)).includes("typed while the file"), "the checkpoint");
    resetComposerDrafts();
    useDraftImages(undefined);
    await Storage.removeItem(DRAFT_STORAGE_PREFIX + key);
  });

  test("the image's file goes when the attachment is removed, the draft is sent, or it is discarded", async () => {
    type Draft = ReturnType<typeof openComposerDraft>;
    type File = Awaited<ReturnType<typeof image>>;
    const sendOk: Admit = async () => ({});
    const cases: { key: string; sessionID: string; prompt: Admit; prepare?: (draft: Draft) => void; act: (draft: Draft, file: File) => Promise<void>; check: (key: string, file: File) => Promise<void> }[] = [
      {
        key: "n25-remove", sessionID: "ses_n25_remove", prompt: refuse,
        act: async (draft, file) => { draft.removeFile(file.id); await draft.flush(); },
        check: async (key, file) => expect(await stored(key)).not.toContain("previewFile"),
      },
      {
        key: "n25-sent", sessionID: "ses_n25_sent", prompt: sendOk, prepare: (draft) => draft.setWritable(true),
        act: async (draft) => { await draft.send(); await draft.flush(); },
        check: async () => {},
      },
      {
        key: "n25-discard", sessionID: "ses_n25_discard", prompt: refuse,
        act: async (draft) => { draft.close({ discard: true }); },
        check: async (key) => expect(await Storage.getItem(DRAFT_STORAGE_PREFIX + key)).toBe(null),
      },
    ];
    for (const c of cases) {
      const folder = memoryFolder();
      useDraftImages(folder.images);
      const draft = openComposerDraft({ sessionID: c.sessionID, draftKey: c.key, prompt: c.prompt });
      await draft.ready;
      c.prepare?.(draft);
      const file = await image(512 * 1024);
      draft.addFiles([file]);
      await draft.flush();
      expect(folder.names()).toEqual([NAME(file.id)]);
      await c.act(draft, file);
      await until(() => folder.names().length === 0, "the file to go");
      await c.check(c.key, file);
      resetComposerDrafts();
      useDraftImages(undefined);
      await Storage.removeItem(DRAFT_STORAGE_PREFIX + c.key);
    }
  });

  test("a file no draft holds is removed when drafts load, and one a draft holds stays", async () => {
    const folder = memoryFolder();
    useDraftImages(folder.images);
    await folder.images.write("stray-from-a-crash", new Uint8Array([1]));
    await folder.images.write("attachment-held", new Uint8Array([2]));
    const heldKey = "n25-held";
    await Storage.setItem(
      DRAFT_STORAGE_PREFIX + heldKey,
      JSON.stringify({ state: { text: "", files: [{ id: "attachment-held", name: "a.png", mimeType: "image/png", size: 9, part: { uri: "file:///up/a.png", name: "a.png" }, previewFile: "attachment-held" }], selection: null }, version: 0 }),
    );
    const draft = openComposerDraft({ sessionID: "ses_n25_orphans", draftKey: "n25-orphans", prompt: refuse });
    await draft.ready;
    await until(() => folder.names().length === 1, "the stray file to go");
    expect(folder.names()).toEqual(["attachment-held"]);
    resetComposerDrafts();
    useDraftImages(undefined);
    await Storage.removeItem(DRAFT_STORAGE_PREFIX + heldKey);
    await Storage.removeItem(DRAFT_STORAGE_PREFIX + "n25-orphans");
  });

  test("where the platform refuses files, the draft works and the checkpoint stays small", async () => {
    useDraftImages(memoryFolder({ refuse: "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM" }).images);
    const key = "n25-refused";
    const draft = openComposerDraft({ sessionID: "ses_n25_refused", draftKey: key, prompt: refuse });
    await draft.ready;
    draft.setText("still typing");
    draft.addFiles([await image(1024 * 1024)]);
    await draft.flush();
    expect((await stored(key)).length).toBeLessThan(4 * 1024);
    expect(await stored(key)).toContain("still typing");
    expect(draft.files().length).toBe(1);
    resetComposerDrafts();
    useDraftImages(undefined);
    await Storage.removeItem(DRAFT_STORAGE_PREFIX + key);
  });

  test("a new session's draft keeps its image file when a session adopts it", async () => {
    const folder = memoryFolder();
    useDraftImages(folder.images);
    const created = newSessionDraft("local", refuse, "n25-adopt");
    await created.model.ready;
    const file = await image(512 * 1024);
    created.model.addFiles([file]);
    await created.model.flush();
    expect(folder.names()).toEqual([NAME(file.id)]);
    created.adopt({ hostId: "local", sessionId: "ses_n25_adopted" });
    await created.model.flush();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(folder.names()).toEqual([NAME(file.id)]);
    expect(await Storage.getItem(DRAFT_STORAGE_PREFIX + draftKey("local", "ses_n25_adopted"))).toContain(`"previewFile":"${NAME(file.id)}"`);
    resetComposerDrafts();
    useDraftImages(undefined);
    await Storage.removeItem(DRAFT_STORAGE_PREFIX + draftKey("local", "ses_n25_adopted"));
  });

  // ---- every inline attachment's bytes are in a file; the record only names them ----

  /** `count` inline images of `bytes` each, as a paste of screenshots prepares them. */
  const screenshots = (count: number, bytes: number) =>
    preparePromptFiles(
      Array.from({ length: count }, (_, index) => ({
        fileName: `shot-${index}.png`,
        mimeType: "image/png",
        readBytes: async () => Uint8Array.from({ length: bytes }, (__, at) => (at * 31 + index) & 255),
      })),
      async () => ({ path: "/unused" }),
    );

  async function reopen(sessionID: string, key: string) {
    resetComposerDrafts();
    const draft = openComposerDraft({ sessionID, draftKey: key, prompt: refuse });
    await draft.ready;
    return draft;
  }

  async function clean(key: string) {
    resetComposerDrafts();
    useDraftImages(undefined);
    await Storage.removeItem(DRAFT_STORAGE_PREFIX + key);
  }

  test("sixteen screenshots and the text survive a restart: their bytes are not in the 5 MiB storage", async () => {
    const folder = memoryFolder();
    useDraftImages(folder.images);
    const key = "d10-many";
    const draft = openComposerDraft({ sessionID: "ses_d10_many", draftKey: key, prompt: refuse });
    await draft.ready;
    const files = await screenshots(16, 250_000);
    draft.addFiles(files);
    draft.setText("with all of them");
    await draft.flush();
    expect((await stored(key)).length).toBeLessThan(16 * 1024);
    expect(folder.names().length).toBe(16);
    const restored = await reopen("ses_d10_many", key);
    expect(restored.getSnapshot().text).toBe("with all of them");
    expect(restored.files().map((file) => file.part.uri)).toEqual(files.map((file) => file.part.uri));
    expect(restored.files()[0]!.previewUri).toBe(restored.files()[0]!.part.uri);
    await clean(key);
  });

  test("an attachment's file is written once, however much is typed", async () => {
    const folder = memoryFolder();
    let writes = 0;
    const write = folder.images.write.bind(folder.images);
    folder.images.write = async (name, bytes) => {
      writes++;
      await write(name, bytes);
    };
    useDraftImages(folder.images);
    const key = "d10-once";
    const draft = openComposerDraft({ sessionID: "ses_d10_once", draftKey: key, prompt: refuse });
    await draft.ready;
    draft.addFiles(await screenshots(2, 1000));
    for (const letter of "typing") draft.setText(draft.getSnapshot().text + letter);
    await draft.flush();
    const restored = await reopen("ses_d10_once", key);
    restored.setText("more");
    await restored.flush();
    expect(writes).toBe(2);
    await clean(key);
  });

  test("a draft saved the old way, data in its record, loads and then moves the data to files", async () => {
    const folder = memoryFolder();
    useDraftImages(folder.images);
    const key = "d10-old";
    const image = "data:image/png;base64,AQID";
    const note = "data:text/plain;base64,aGVsbG8=";
    const old = [
      { id: "attachment-1-1", name: "a.png", mimeType: "image/png", size: 3, part: { uri: image, name: "a.png" } },
      { id: "attachment-1-2", name: "note.txt", mimeType: "text/plain", size: 5, part: { uri: note, name: "note.txt" } },
    ];
    await Storage.setItem(DRAFT_STORAGE_PREFIX + key, JSON.stringify({ state: { text: "old draft", files: old, selection: null }, version: 0 }));
    const draft = openComposerDraft({ sessionID: "ses_d10_old", draftKey: key, prompt: refuse });
    await draft.ready;
    expect(draft.getSnapshot().text).toBe("old draft");
    expect(draft.files().map((file) => file.part.uri)).toEqual([image, note]);
    await draft.flush();
    expect(await stored(key)).not.toContain("base64,AQID");
    expect(folder.names()).toEqual(["attachment-1-1", "attachment-1-2"]);
    const restored = await reopen("ses_d10_old", key);
    expect(restored.files().map((file) => [file.name, file.part.uri])).toEqual([["a.png", image], ["note.txt", note]]);
    await clean(key);
  });

  test("a write the storage refuses keeps the draft saved before, with its files, and says so", async () => {
    const folder = memoryFolder();
    useDraftImages(folder.images);
    const key = "d10-full";
    const draft = openComposerDraft({ sessionID: "ses_d10_full", draftKey: key, prompt: refuse });
    await draft.ready;
    const [file] = await screenshots(1, 1000);
    draft.addFiles([file!]);
    draft.setText("saved");
    await draft.flush();
    const before = await stored(key);
    const setItem = Storage.setItem;
    let refused = 0;
    Storage.setItem = async (name, value) => {
      if (name !== DRAFT_STORAGE_PREFIX + key) return setItem.call(Storage, name, value);
      refused++;
      throw Object.assign(new Error("storage is full"), { code: "ERR_NSH_QUOTA_EXCEEDED" });
    };
    try {
      draft.removeFile(file!.id);
      draft.setText("not saved");
      await draft.flush();
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(await stored(key)).toBe(before);
      expect(folder.names()).toEqual([NAME(file!.id)]);
      expect(String((draft.attachmentError() as Error).message)).toContain("could not be saved");
      // One report, and no write after write while nothing changes.
      const attempts = refused;
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(refused).toBe(attempts);
    } finally {
      Storage.setItem = setItem;
    }
    // The next save goes through: the record and the files follow the draft again.
    draft.setText("saved again");
    await draft.flush();
    expect(await stored(key)).toContain("saved again");
    expect(draft.attachmentError()).toBeUndefined();
    await until(() => folder.names().length === 0, "the removed file to go");
    await clean(key);
  });

  const gate = () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    return { held, release };
  };

  test("an attachment put back while its removal is being saved keeps its file", async () => {
    const folder = memoryFolder();
    useDraftImages(folder.images);
    const key = "d10-back-saving";
    const draft = openComposerDraft({ sessionID: "ses_d10_back_saving", draftKey: key, prompt: refuse });
    await draft.ready;
    const [file] = await screenshots(1, 1000);
    draft.addFiles([file!]);
    draft.setText("keep");
    await draft.flush();
    const setItem = Storage.setItem;
    const write = gate();
    let writing = false;
    Storage.setItem = async (name, value) => {
      if (name === DRAFT_STORAGE_PREFIX + key && !writing) {
        writing = true;
        await write.held;
      }
      return setItem.call(Storage, name, value);
    };
    try {
      draft.removeFile(file!.id);
      const saving = draft.flush();
      await until(() => writing, "the checkpoint to be written");
      draft.addFiles([file!]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      write.release();
      await saving;
      await draft.flush();
    } finally {
      Storage.setItem = setItem;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    const restored = await reopen("ses_d10_back_saving", key);
    expect([folder.names(), restored.files().map((each) => each.part.uri)]).toEqual([[NAME(file!.id)], [file!.part.uri]]);
    await clean(key);
  });

  // The removal is under way, after a save or at the end of a write whose attachment had gone: the new file waits for it.
  for (const when of ["after its record was saved", "as its file was first written"] as const) {
    test(`an attachment put back while its file is being removed, ${when}, keeps its file`, async () => {
      const folder = memoryFolder();
      const write = gate();
      const removal = gate();
      let removing = false;
      const written = folder.images.write.bind(folder.images);
      const removed = folder.images.remove.bind(folder.images);
      folder.images.write = async (name, bytes) => {
        await write.held;
        await written(name, bytes);
      };
      folder.images.remove = async (names) => {
        removing = true;
        await removal.held;
        await removed(names);
      };
      useDraftImages(folder.images);
      const session = `ses_d10_back_${when.startsWith("after") ? "saved" : "written"}`;
      const draft = openComposerDraft({ sessionID: session, draftKey: session, prompt: refuse });
      await draft.ready;
      const [file] = await screenshots(1, 1000);
      draft.addFiles([file!]);
      draft.setText("keep");
      if (when === "after its record was saved") {
        write.release();
        await draft.flush();
        draft.removeFile(file!.id);
        await draft.flush();
      } else {
        draft.removeFile(file!.id);
        write.release();
      }
      await until(() => removing, "the removal to start");
      draft.addFiles([file!]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      removal.release();
      await draft.flush();
      await new Promise((resolve) => setTimeout(resolve, 20));
      const restored = await reopen(session, session);
      expect([folder.names(), restored.files().map((each) => each.part.uri)]).toEqual([[NAME(file!.id)], [file!.part.uri]]);
      await clean(session);
    });
  }

  test("a file that cannot be read now stays in the record; one that is gone is named", async () => {
    const folder = memoryFolder();
    useDraftImages(folder.images);
    const key = "d10-unread";
    const draft = openComposerDraft({ sessionID: "ses_d10_unread", draftKey: key, prompt: refuse });
    await draft.ready;
    const files = await screenshots(2, 1000);
    draft.addFiles(files);
    draft.setText("keep");
    await draft.flush();
    const read = folder.images.read.bind(folder.images);
    folder.images.read = async (name) => {
      if (name === NAME(files[0]!.id)) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      return name === NAME(files[1]!.id) ? null : read(name);
    };
    const restored = await reopen("ses_d10_unread", key);
    expect(restored.files()).toEqual([]);
    expect(String((restored.attachmentError() as Error).message)).toContain("shot-1.png");
    restored.setText("keep typing");
    await restored.flush();
    folder.images.read = read;
    const again = await reopen("ses_d10_unread", key);
    expect(again.files().map((file) => file.name)).toEqual(["shot-0.png"]);
    await clean(key);
  });

  test("a file added while the draft is still loading joins the saved ones", async () => {
    const folder = memoryFolder();
    useDraftImages(folder.images);
    const key = "d10-adopt";
    const draft = openComposerDraft({ sessionID: "ses_d10_adopt", draftKey: key, prompt: refuse });
    await draft.ready;
    const [saved, added] = await screenshots(2, 1000);
    draft.addFiles([saved!]);
    await draft.flush();
    resetComposerDrafts();
    const restored = openComposerDraft({ sessionID: "ses_d10_adopt", draftKey: key, prompt: refuse });
    restored.addFiles([added!]);
    await restored.ready;
    expect(restored.files().map((file) => file.id)).toEqual([saved!.id, added!.id]);
    await clean(key);
  });

  test("a deleted session's draft goes, live or only stored, with its files", async () => {
    const folder = memoryFolder();
    useDraftImages(folder.images);
    const core = createFixtureCore({ streamDelayMs: 1, offlineHost: false });
    useDeletedSessionDrafts(core);
    const host = core.host("local")!;
    await until(() => host.phase() === "ready", "the fixture host to sync");
    const open = sessionDraft("local", fixtureIds.idle, refuse);
    const stored_ = sessionDraft("local", fixtureIds.working, refuse);
    for (const [draft, text] of [[open, "open"], [stored_, "stored"]] as const) {
      await draft.ready;
      draft.addFiles(await screenshots(1, 1000));
      draft.setText(text);
      await draft.flush();
    }
    // One of them is only in storage (no composer has opened it in this run).
    resetComposerDrafts();
    const live = sessionDraft("local", fixtureIds.idle, refuse);
    await live.ready;
    expect(folder.names().length).toBe(2);
    await host.deleteSession(fixtureIds.idle);
    await host.deleteSession(fixtureIds.working);
    await until(() => folder.names().length === 0, "the files to go");
    expect(await stored(draftKey("local", fixtureIds.idle))).toBe("");
    expect(await stored(draftKey("local", fixtureIds.working))).toBe("");
    resetComposerDrafts();
    useDraftImages(undefined);
    core.dispose();
  });

  test("a new session adopted while its file is still being written keeps the file", async () => {
    const folder = memoryFolder();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const write = folder.images.write.bind(folder.images);
    folder.images.write = async (name, bytes) => {
      await gate;
      await write(name, bytes);
    };
    useDraftImages(folder.images);
    const created = newSessionDraft("local", refuse, "d10-adopt-early");
    await created.model.ready;
    const [file] = await screenshots(1, 1000);
    created.model.addFiles([file!]);
    created.adopt({ hostId: "local", sessionId: "ses_d10_early" });
    release();
    await created.model.flush();
    expect(folder.names()).toEqual([NAME(file!.id)]);
    const key = draftKey("local", "ses_d10_early");
    const restored = await reopen("ses_d10_early", key);
    expect(restored.files().map((each) => each.part.uri)).toEqual([file!.part.uri]);
    expect(await Storage.getItem(DRAFT_STORAGE_PREFIX + draftKey("local", "new-workspace:d10-adopt-early"))).toBe(null);
    await clean(key);
  });

  test("a file that is gone reads as null, lists nothing, and removing it is no error", async () => {
    const { images } = memoryFolder();
    expect(await images.names()).toEqual([]);
    expect(await images.read("a")).toBe(null);
    await images.write("a", new Uint8Array([1, 2, 3]));
    await images.remove(["a", "gone"]);
    expect(await images.names()).toEqual([]);
  });
});

describe("draft-images.test", () => {
  test("an attachment id is a safe file name, and only a refused fs stops the store", () => {
    expect(imageFileName("attachment-17-1")).toBe("attachment-17-1");
    expect(imageFileName("a/b c")).toBe("a%2Fb%20c");
    expect(isRefused({ code: "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM" })).toBe(true);
    expect(isRefused({ code: "ERR_ACCESS_DENIED" })).toBe(true);
    expect(isRefused({ code: "ENOSPC" })).toBe(false);
    expect(isRefused(new Error("x"))).toBe(false);
  });

  test("a data URI is decoded in one call, any other string is not an image", () => {
    expect([...dataUriBytes("data:image/png;base64,AQID")!]).toEqual([1, 2, 3]);
    expect(dataUriBytes("file:///x.png")).toBe(null);
    expect(dataUriBytes("data:text/plain,hello")).toBe(null);
  });
});

describe("draft-prompt.test", () => {
  function sendable(prompt: Admit) {
    const draft = openComposerDraft({ sessionID: "ses_memory_retain", prompt });
    draft.setWritable(true);
    draft.setText("hello");
    return draft;
  }

  test("releasing the only mounted composer stops the draft from sending through it", async () => {
    let calls = 0;
    const admit: Admit = async () => {
      calls++;
    };
    const draft = sendable(admit);
    draft.mountPrompt(admit)();
    await expect(draft.send()).resolves.toBe(false);
    expect(calls).toBe(0);
    const submission = draft.submission();
    expect(submission.kind).toBe("failed");
    if (submission.kind === "failed") expect(String((submission.error as Error).message)).toContain("Open the session to send");
  });

  for (const [title, olderFirst] of [
    ["the older composer still sends after the newer one unmounts", false],
    ["the older composer unmounting first keeps the newer one's prompt, then refuses", true],
  ] as const) {
    test(title, async () => {
      const calls = { older: 0, newer: 0 };
      const older: Admit = async () => void calls.older++;
      const newer: Admit = async () => void calls.newer++;
      const draft = sendable(older);
      const offOlder = draft.mountPrompt(older);
      const offNewer = draft.mountPrompt(newer);
      (olderFirst ? offOlder : offNewer)();
      await expect(draft.send()).resolves.toBe(true);
      expect([calls.older, calls.newer]).toEqual(olderFirst ? [0, 1] : [1, 0]);
      (olderFirst ? offNewer : offOlder)();
      draft.setText("again");
      await expect(draft.send()).resolves.toBe(false);
    });
  }

  test("a send in flight across a release completes", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const admit: Admit = async () => {
      await gate;
    };
    const draft = sendable(admit);
    const off = draft.mountPrompt(admit);
    const sent = draft.send();
    off();
    release();
    await expect(sent).resolves.toBe(true);
    expect(draft.getSnapshot().text).toBe("");
  });

  // Typing while a send is in flight: the send drops exactly the text it sent and keeps what was typed after it.
  function gated() {
    let release!: () => void;
    let fail = false;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const admit: Admit = async () => {
      await gate;
      if (fail) throw new Error("boom");
    };
    return { admit, succeed: () => release(), fail: () => ((fail = true), release()) };
  }

  test("text typed after the sent text while the send is in flight stays, without the sent text", async () => {
    const send = gated();
    const draft = sendable(send.admit);
    const off = draft.mountPrompt(send.admit);
    const sent = draft.send();
    draft.setText("helloSecond line");
    send.succeed();
    await expect(sent).resolves.toBe(true);
    expect(draft.getSnapshot().text).toBe("Second line");
    off();
  });

  test("an edit inside the sent text while the send is in flight keeps the whole draft", async () => {
    const send = gated();
    const draft = sendable(send.admit);
    const off = draft.mountPrompt(send.admit);
    const sent = draft.send();
    draft.setText("hullo");
    send.succeed();
    await expect(sent).resolves.toBe(true);
    expect(draft.getSnapshot().text).toBe("hullo");
    off();
  });

  test("a failed send keeps the sent text and what was typed during it, for a retry", async () => {
    const send = gated();
    const draft = sendable(send.admit);
    const off = draft.mountPrompt(send.admit);
    const sent = draft.send();
    draft.setText("hello world");
    send.fail();
    await expect(sent).resolves.toBe(false);
    expect(draft.getSnapshot().text).toBe("hello world");
    off();
  });

  test("a failed send retries through the composer that adopted the draft", async () => {
    let ok = 0;
    const failing: Admit = async () => {
      throw new Error("boom");
    };
    const draft = sendable(failing);
    const off = draft.mountPrompt(failing);
    await expect(draft.send()).resolves.toBe(false);
    off();
    draft.setPrompt(async () => {
      ok++;
    });
    expect(draft.getSnapshot().canRetry).toBe(true);
    await expect(draft.retry()).resolves.toBe(true);
    expect(ok).toBe(1);
    expect(draft.getSnapshot().text).toBe("");
  });

  test("a failed attempt with its own admit retries through that admit even after the composer unmounted", async () => {
    let calls = 0;
    const override: Admit = async () => {
      calls++;
      if (calls === 1) throw new Error("first fails");
    };
    const plain: Admit = async () => undefined;
    const draft = sendable(plain);
    const off = draft.mountPrompt(plain);
    await expect(draft.send("queue", undefined, override)).resolves.toBe(false);
    off();
    await expect(draft.retry()).resolves.toBe(true);
    expect(calls).toBe(2);
  });

  test("a new-session draft's prompt is released when its screen unmounts (NewSessionScreen)", async () => {
    let calls = 0;
    const submit: Admit = async () => {
      calls++;
    };
    const drafts = newSessionDraft("local", submit, "memory-retain-draft");
    const draft = drafts.model;
    const off = draft.mountPrompt(submit);
    await draft.ready;
    draft.setWritable(true);
    draft.setText("first prompt");
    off();
    await expect(draft.send()).resolves.toBe(false);
    expect(calls).toBe(0);
    const submission = draft.submission();
    expect(submission.kind).toBe("failed");
    if (submission.kind === "failed") expect(String((submission.error as Error).message)).toContain("Open the session to send");
    // The next screen of this draft adopts it by mounting its prompt again.
    draft.discardFailed();
    const offAgain = draft.mountPrompt(async () => {
      calls++;
    });
    await expect(draft.send()).resolves.toBe(true);
    expect(calls).toBe(1);
    offAgain();
    resetComposerDrafts();
  });
});


describe("draft signals", () => {
  test("typing does not notify readers of files, submission or replacement", () => {
    const draft = openComposerDraft({ sessionID: "ses_draft_signals", prompt: async () => undefined });
    let filesRuns = 0;
    let submissionRuns = 0;
    let replacementRuns = 0;
    const files = computed(() => {
      filesRuns++;
      return draft.files();
    });
    const submission = computed(() => {
      submissionRuns++;
      return draft.submission();
    });
    const replacement = computed(() => {
      replacementRuns++;
      return draft.replacement();
    });
    files();
    submission();
    replacement();
    draft.setText("hello");
    expect(draft.text()).toBe("hello");
    expect(filesRuns).toBe(1);
    expect(submissionRuns).toBe(1);
    expect(replacementRuns).toBe(1);
  });

  test("a state change publishes text, canSend and replacement together", () => {
    const draft = openComposerDraft({ sessionID: "ses_draft_atomic", prompt: async () => undefined });
    draft.setWritable(true);
    const seen: [string, boolean, number][] = [];
    effect(() => {
      seen.push([draft.text(), draft.canSend(), draft.replacement()]);
    });
    draft.setText("hello");
    draft.replaceText("fresh");
    draft.discard();
    expect(seen).toEqual([
      ["", false, 0],
      ["hello", true, 0],
      ["fresh", true, 1],
      ["", false, 2],
    ]);
  });
});
