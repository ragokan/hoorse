// Merged from several smaller test files: each former file keeps its tests under its own describe.
// Run: nsh test src/features/composer/draft.test.ts
import { computed, effect, Storage } from "nsh";
import { describe, expect, test } from "nsh/test";
import { preparePromptFiles } from "../../core/model/prompt-files";
import { DRAFT_STORAGE_PREFIX, draftKey, newSessionDraft, openComposerDraft, resetComposerDrafts, useDraftImages, type Admit } from "./draft";
import { fileDraftImages, type DraftImageFiles, dataUriBytes, deviceDraftImages, imageFileName, isRefused } from "./draft-images";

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

  test("a value an earlier build wrote with the preview copy is compacted on its first read", async () => {
    const key = "n25-old";
    const name = DRAFT_STORAGE_PREFIX + key;
    const data = "data:image/png;base64," + "QUJD".repeat(4096);
    const old = { state: { text: "kept", files: [{ id: "a1", name: "shot.png", mimeType: "image/png", size: 12288, part: { uri: data, name: "shot.png" }, previewUri: data }], selection: null }, version: 0 };
    await Storage.setItem(name, JSON.stringify(old));
    const draft = openComposerDraft({ sessionID: "ses_n25_old", draftKey: key, prompt: refuse });
    await draft.flush();
    expect(draft.text()).toBe("kept");
    const stored = (await Storage.getItem(name)) ?? "";
    expect(stored.includes("previewUri")).toBe(false);
    expect(stored.length).toBeLessThan(data.length + 1024);
    resetComposerDrafts();
    await Storage.removeItem(name);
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
});

describe("draft-images.test", () => {
  function memoryFiles() {
    const files = new Map<string, Uint8Array>();
    const dirs = new Set<string>();
    const enoent = () => Object.assign(new Error("no such file"), { code: "ENOENT" });
    const fake = {
      mkdir: async (path: string) => void dirs.add(path),
      writeFile: async (path: string, data: string | Uint8Array) => {
        files.set(path, typeof data === "string" ? new TextEncoder().encode(data) : data);
      },
      readFile: async (path: string) => {
        const found = files.get(path);
        if (!found) throw enoent();
        return found;
      },
      readdir: async (path: string) => {
        if (!dirs.has(path)) throw enoent();
        return [...files.keys()].filter((key) => key.startsWith(path + "/")).map((key) => key.slice(path.length + 1));
      },
      unlink: async (path: string) => {
        if (!files.delete(path)) throw enoent();
      },
    };
    return { files, fake: fake as unknown as DraftImageFiles };
  }

  test("keeps an image's bytes in a file, reads them back, lists and removes them", async () => {
    const { files, fake } = memoryFiles();
    const images = fileDraftImages({ dir: "/data/draft-images", files: fake });
    expect(await images.names()).toEqual([]);
    expect(await images.read("a")).toBe(null);
    await images.write("a", new Uint8Array([1, 2, 3]));
    await images.write("b", new Uint8Array([4]));
    expect([...(await images.read("a"))!]).toEqual([1, 2, 3]);
    expect([...(await images.names())].sort()).toEqual(["a", "b"]);
    expect([...files.keys()].sort()).toEqual(["/data/draft-images/a", "/data/draft-images/b"]);
    await images.remove(["a", "gone"]);
    expect(await images.names()).toEqual(["b"]);
  });

  test("an attachment id is a safe file name, and only a refused fs stops the store", () => {
    expect(imageFileName("attachment-17-1")).toBe("attachment-17-1");
    expect(imageFileName("a/b c")).toBe("a%2Fb%20c");
    expect(isRefused({ code: "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM" })).toBe(true);
    expect(isRefused({ code: "ERR_ACCESS_DENIED" })).toBe(true);
    expect(isRefused({ code: "ENOSPC" })).toBe(false);
    expect(isRefused(new Error("x"))).toBe(false);
  });

  test("a device with no data folder has no store, one with a folder has", () => {
    expect(deviceDraftImages(null)).toBe(null);
    expect(deviceDraftImages("/data")).not.toBe(null);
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
