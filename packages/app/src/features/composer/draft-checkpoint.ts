// A draft on this device: its checkpoint record in Storage and the files its attachments' bytes are kept in.
import { Storage } from "nsh";
import { dataUriBytes, deviceDraftImages, imageFileName, isRefused, previewUrl, releasePreview, type DraftImages } from "./draft-images";
import type { DraftSelection } from "./draft";
import type { ComposerFile } from "./logic/state";

const DRAFT_PERSIST_INTERVAL_MS = 200;
export const DRAFT_STORAGE_PREFIX = "@hoorse:draft:";

// The files attachments' bytes are kept in (draft-images.ts): this device's, unless a test sets its own.
let images: DraftImages | null | undefined;

export function draftImages(): DraftImages | null {
  return images === undefined ? (images = deviceDraftImages()) : images;
}

/** Tests: use `next` as the file store (null: none; undefined: this device's again). */
export function useDraftImages(next: DraftImages | null | undefined): void {
  images = next;
  swept = false;
  liveImages.clear();
}

interface SavedDraft {
  text: string;
  files: ComposerFile[];
  selection?: DraftSelection | null;
}

/** The file an attachment's bytes are in. */
interface KeptFile {
  name: string;
  /**
   * The `data:…;base64,` head, when the file holds what the prompt sends (`part.uri`). Without it the file holds a
   * large image's preview, and the prompt sends the upload.
   */
  head?: string;
  /** The `blob:` URL made for a large image's preview this run. */
  url?: string;
}

/** A saved draft, and the file each of its attachments kept (attachment id → file). */
type ParsedDraft = SavedDraft & { kept: Map<string, KeptFile> };

/** `data:…;base64,` of a base64 data URI, null for any other. */
function dataHead(uri: string): string | null {
  if (!uri.startsWith("data:")) return null;
  const at = uri.indexOf(";base64,");
  return at < 0 ? null : uri.slice(0, at + ";base64,".length);
}

/** An inline image's preview is its own data, which a checkpoint does not keep twice. */
function withPreview(file: ComposerFile): ComposerFile {
  return file.previewUri === undefined && file.part.uri.startsWith("data:image/") ? { ...file, previewUri: file.part.uri } : file;
}

export function parseSavedDraft(raw: string | null): ParsedDraft | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as { state?: Partial<SavedDraft> };
    const state = parsed?.state;
    if (!state || typeof state.text !== "string" || !Array.isArray(state.files)) return undefined;
    const kept = new Map<string, KeptFile>();
    const files = state.files
      .filter(
        (file): file is ComposerFile & { previewFile?: unknown; dataFile?: unknown; dataHead?: unknown } =>
          !!file && typeof file.id === "string" && typeof file.name === "string" && typeof file.part?.uri === "string",
      )
      .map(({ previewFile, dataFile, dataHead: head, ...file }) => {
        if (typeof dataFile === "string" && dataFile && typeof head === "string") kept.set(file.id, { name: dataFile, head });
        else if (typeof previewFile === "string" && previewFile) kept.set(file.id, { name: previewFile });
        // Drafts saved before the bytes moved to files hold them in `part.uri`.
        return withPreview(file);
      });
    const selection = state.selection;
    const validSelection =
      selection && typeof selection.hostId === "string" && typeof selection.agent === "string" ? selection : null;
    return { text: state.text, files, selection: validSelection, kept };
  } catch {
    return undefined;
  }
}

/** The files this run made or restored: the sweep leaves them alone. */
const liveImages = new Set<string>();

/** Where the platform refused `fs`, the draft keeps no files for the rest of the run. */
export function stopImages(error: unknown): void {
  if (isRefused(error)) images = null;
}

/** The removals under way, in order: a file written again under a removed name waits for them. */
let removing: Promise<void> = Promise.resolve();
function removeImages(store: DraftImages, names: readonly string[]): void {
  removing = removing.then(() => store.remove(names)).catch(stopImages);
}

/** A file no draft's checkpoint names is left over from a crash: removed once, when the first draft loads. */
let swept = false;
export function sweepDraftImages(): void {
  const store = draftImages();
  if (!store || swept) return;
  swept = true;
  void (async () => {
    try {
      // The files first: one a draft writes after this listing is not in it, and one in it was added to liveImages before its write.
      const present = await store.names();
      const referenced = new Set<string>();
      for (const key of await Storage.keys()) {
        if (!key.startsWith(DRAFT_STORAGE_PREFIX)) continue;
        for (const file of parseSavedDraft(await Storage.getItem(key))?.kept.values() ?? []) referenced.add(file.name);
      }
      const stale = present.filter((stored) => !referenced.has(stored) && !liveImages.has(stored));
      if (stale.length > 0) await store.remove(stale);
    } catch (error) {
      stopImages(error);
    }
  })();
}

const emptyDraft = (draft: SavedDraft) => !draft.text && draft.files.length === 0 && !draft.selection;

/**
 * The checkpoint of one draft, in Storage (5 MiB for the whole app). An attachment's bytes are not in it: each is
 * written once to a file of its own (draft-images.ts) and the record names the file: an inline attachment's data,
 * and a large image's preview (its data is the upload). Drafts saved before this hold the data in the record and
 * move to files on their first save. Where no file can be written the record holds the data.
 *
 * Nothing saved is lost to a failed write: the record changes only when Storage takes it, and a file is removed
 * only after a record that no longer names it was saved. A refused write is told to `onError` once, and goes
 * again with the next change. `onPreview` is told the short URL that replaces a large image's data URI once its
 * file is written, and when a restored preview has loaded.
 */
export function draftCheckpoint(
  key: string,
  options: { onPreview?: (id: string, url: string) => void; onError?: (error: unknown) => void; onSaved?: () => void } = {},
) {
  let name = DRAFT_STORAGE_PREFIX + key;
  /** Keys the draft moved away from: their records go once it is saved under the new one. */
  const left = new Set<string>();
  let pending: SavedDraft | null | undefined; // undefined: nothing pending; null: a clear
  let latest: SavedDraft | undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastWriteAt = -Infinity;
  let writing: Promise<void> = Promise.resolve();
  let failing = false;
  const kept = new Map<string, KeptFile>();
  const keeping = new Map<string, Promise<void>>();
  let ids = new Set<string>();
  let trackedFiles: readonly ComposerFile[] | null | undefined;
  /** Files of attachments that are gone, removed after the record that no longer names them is saved. */
  const dropped = new Set<string>();
  /** Attachments whose bytes the saved record itself holds. */
  let inlined = new Set<string>();
  /** Saved attachments whose file could not be read this time: the record keeps naming them. */
  let unread: { file: ComposerFile; kept: KeptFile }[] = [];

  /** An attachment as the record holds it. */
  const record = (file: ComposerFile, stored: KeptFile | undefined): object => {
    const { previewUri, ...rest } = file;
    void previewUri;
    if (!stored) return rest;
    if (!stored.head) return { ...rest, previewFile: stored.name };
    return { ...rest, part: { ...rest.part, uri: "" }, dataFile: stored.name, dataHead: stored.head };
  };
  // An attachment whose bytes are on their way to a file is not written into the record meanwhile (a write never
  // waits for a file), unless the record already holds them.
  const written = (draft: SavedDraft) =>
    draft.files.filter((file) => !keeping.has(file.id) || inlined.has(file.id) || !dataHead(file.part.uri));

  const save = async () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const value = pending;
    pending = undefined;
    if (value === undefined) return;
    lastWriteAt = Date.now();
    const gone = [...dropped];
    const moved = [...left];
    try {
      if (value === null || (emptyDraft(value) && unread.length === 0)) {
        await Storage.removeItem(name);
        inlined = new Set();
      } else {
        const files = written(value);
        const state = { ...value, files: [...unread.map((entry) => record(entry.file, entry.kept)), ...files.map((file) => record(file, kept.get(file.id)))] };
        await Storage.setItem(name, JSON.stringify({ state, version: 0 }));
        inlined = new Set(files.filter((file) => !kept.has(file.id) && dataHead(file.part.uri)).map((file) => file.id));
      }
    } catch (error) {
      if (pending === undefined) pending = value;
      if (!failing) {
        failing = true;
        options.onError?.(error);
      }
      throw error;
    }
    if (failing) {
      failing = false;
      options.onSaved?.();
    }
    for (const other of moved) {
      left.delete(other);
      if (other !== name) await Storage.removeItem(other);
    }
    // An attachment put back during the write has left `dropped`: its file stays.
    const stale = gone.filter((stored) => dropped.delete(stored));
    const store = draftImages();
    if (store && stale.length) removeImages(store, stale);
  };
  /** One write at a time, in order; rejects when Storage refuses it. */
  const writeNow = () => {
    const done = writing.then(save);
    writing = done.catch(() => {});
    return done;
  };
  const schedule = () => {
    if (timer) return;
    const wait = Math.max(0, DRAFT_PERSIST_INTERVAL_MS - (Date.now() - lastWriteAt));
    timer = setTimeout(() => void writeNow().catch(() => {}), wait);
  };
  // Waits for the files being written, so a flush stores their names too.
  const settled = async () => {
    await Promise.all([...keeping.values()]);
    await writeNow();
  };

  function drop(id: string) {
    const stored = kept.get(id);
    if (!stored) return;
    kept.delete(id);
    liveImages.delete(stored.name);
    if (stored.url) releasePreview(stored.url);
    dropped.add(stored.name);
  }
  function keep(file: ComposerFile) {
    const head = dataHead(file.part.uri);
    // An inline attachment's data; else a large image's preview, whose prompt sends the upload.
    const uri = head ? file.part.uri : file.previewUri?.startsWith("data:") ? file.previewUri : undefined;
    const store = draftImages();
    if (!store || !uri || kept.has(file.id) || keeping.has(file.id)) return;
    const stored = imageFileName(file.id);
    dropped.delete(stored);
    const task = (async () => {
      await removing; // Out of the caller's turn (typing is never held up by the file), and after a removal of this name.
      const bytes = dataUriBytes(uri);
      if (!bytes) return;
      liveImages.add(stored);
      await store.write(stored, bytes);
      if (!ids.has(file.id)) {
        liveImages.delete(stored);
        removeImages(store, [stored]);
        return;
      }
      const made: KeptFile = { name: stored, ...(head ? { head } : {}) };
      kept.set(file.id, made);
      if (!head && options.onPreview) {
        made.url = previewUrl(bytes, file.mimeType);
        options.onPreview(file.id, made.url);
      }
      // The next checkpoint names the file.
      if (pending === undefined && latest) pending = latest;
      schedule();
    })()
      .catch((error: unknown) => {
        liveImages.delete(stored);
        stopImages(error);
        // The record holds the data instead.
        if (pending === undefined && latest) pending = latest;
        schedule();
      })
      .finally(() => keeping.delete(file.id));
    keeping.set(file.id, task);
  }
  function track(files: readonly ComposerFile[] | null) {
    trackedFiles = files;
    ids = new Set(files?.map((file) => file.id));
    for (const file of files ?? []) keep(file);
    for (const id of [...kept.keys()]) if (!ids.has(id)) drop(id);
  }

  return {
    /** The saved draft, with its attachments' data read back; `lost` names those whose file is gone or unreadable. */
    read: async () => {
      // A route can remount before the coalesced write has reached storage.
      await settled().catch(() => {});
      const saved = parseSavedDraft(await Storage.getItem(name));
      if (!saved) return undefined;
      const files: ComposerFile[] = [];
      const lost: string[] = [];
      for (const file of saved.files) {
        const stored = saved.kept.get(file.id);
        if (!stored) {
          if (dataHead(file.part.uri)) inlined.add(file.id);
          files.push(file);
          continue;
        }
        liveImages.add(stored.name);
        if (!stored.head) {
          kept.set(file.id, stored);
          files.push(file);
          continue;
        }
        try {
          const store = draftImages();
          if (!store) throw new Error("This device keeps no files.");
          const bytes = await store.read(stored.name);
          if (!bytes) {
            liveImages.delete(stored.name);
            lost.push(file.name);
            continue;
          }
          kept.set(file.id, stored);
          files.push(withPreview({ ...file, part: { ...file.part, uri: stored.head + Buffer.from(bytes).toString("base64") } }));
        } catch (error) {
          stopImages(error);
          unread.push({ file, kept: stored });
          lost.push(file.name);
        }
      }
      return { text: saved.text, selection: saved.selection, files, lost };
    },
    write: (draft: SavedDraft) => {
      pending = draft;
      // Kept so a file that finishes writing later can schedule a checkpoint naming it.
      latest = draft;
      // Typing replaces only the text; the attachment list is the same array and need not be scanned.
      if (draft.files !== trackedFiles) track(draft.files);
      // An emptied draft (sent, or everything deleted) goes at once.
      if (emptyDraft(draft)) void writeNow().catch(() => {});
      else schedule();
    },
    /** Forgets the draft, an attachment that could not be read included. */
    clear: () => {
      pending = null;
      latest = undefined;
      for (const entry of unread) dropped.add(entry.kept.name);
      unread = [];
      if (trackedFiles !== null) track(null);
      return writeNow();
    },
    flush: settled,
    /** A new session's draft becomes the created session's: saved under `next`, then the old record goes. */
    move: (next: string) => {
      left.add(name);
      name = DRAFT_STORAGE_PREFIX + next;
    },
    /** Loads the preview of each restored large image that has a file and none yet, off the hydration's path. */
    restorePreviews: async (files: readonly ComposerFile[]) => {
      const store = draftImages();
      if (!store || !options.onPreview) return;
      for (const file of files) {
        const stored = kept.get(file.id);
        // An inline attachment needs none: an image's preview is its own data, and any other file has no preview.
        if (!stored || stored.head || stored.url || file.previewUri) continue;
        try {
          const bytes = await store.read(stored.name);
          if (!ids.has(file.id) || kept.get(file.id) !== stored) continue;
          if (!bytes) {
            // The file is gone: the next checkpoint no longer names it.
            kept.delete(file.id);
            liveImages.delete(stored.name);
            continue;
          }
          stored.url = previewUrl(bytes, file.mimeType);
          options.onPreview(file.id, stored.url);
        } catch (error) {
          stopImages(error);
        }
      }
    },
    /** The draft closed: its preview URLs go, its files stay for the next open. */
    release: () => {
      for (const stored of kept.values()) {
        if (stored.url) releasePreview(stored.url);
        stored.url = undefined;
      }
    },
  };
}
