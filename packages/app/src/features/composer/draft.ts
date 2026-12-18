// The composer's draft: text, files, the chosen agent/model of a new session, and the send attempt.
// One live draft per session for the app's life; the `@hoorse:draft:<key>` checkpoint is written at most every 200 ms.
// Reads are signals, so a binding re-renders only what it reads. Picker preparation lives in attachments.ts.
import { batch, signal, Storage, type Accessor } from "nsh";
import type { RouteOf } from "../../app";
import { assertPromptFileSize, assertPromptSize, createMessageID, type ModelRef, type PermissionRule, type PromptFile } from "../../core";
import {
  dataUriBytes,
  deviceDraftImages,
  imageFileName,
  isRefused,
  previewUrl,
  releasePreview,
  type DraftImages,
} from "./draft-images";
import type { ComposerFile } from "./logic/state";

export type SubmissionState = { kind: "idle" | "sending" } | { kind: "failed"; error: unknown };

/** A new session's agent, model and permissions, saved with its draft (DraftSelectionSchema). */
export interface DraftSelection {
  hostId: string;
  agent: string;
  model: ModelRef | null;
  permissions?: PermissionRule[];
}

export interface DraftState {
  hydrated: boolean;
  draftSelection: DraftSelection | null;
  discarded: boolean;
  text: string;
  files: ComposerFile[];
  attachmentError: unknown;
  /** Bumped when the draft, not the user, replaced the text (send cleared it, recall, a failed send restored it). */
  replacement: number;
  submission: SubmissionState;
  canSend: boolean;
  canRetry: boolean;
  writable: boolean;
}

/** What one send hands its owner: the prompt, with a client `msg_` id that a retry reuses. */
export interface Submission {
  id: string;
  sessionID: string;
  text: string;
  files: PromptFile[];
  delivery?: "steer" | "queue";
}

export type Admit = (input: Submission, options: { signal: AbortSignal }) => Promise<unknown>;

/** The prompt of a draft no composer shows: sending refuses until a composer adopts it. */
const refusingPrompt: Admit = () => Promise.reject(new Error("Open the session to send this prompt."));

interface Attempt {
  admit?: Admit;
  beforeSend?: (options: { signal: AbortSignal }) => Promise<unknown>;
  input: Submission;
  revision: number;
  textRevision: number;
  /** The draft's text when it was sent, untrimmed: what a successful send drops from the front of the draft. */
  text: string;
  fileIDs: string[];
}

// ---- checkpoint ----

const DRAFT_PERSIST_INTERVAL_MS = 200;
export const DRAFT_STORAGE_PREFIX = "@hoorse:draft:";

// The files large images are kept in (draft-images.ts): this device's, unless a test sets its own.
let images: DraftImages | null | undefined;

function draftImages(): DraftImages | null {
  return images === undefined ? (images = deviceDraftImages()) : images;
}

/** Tests: use `next` as the image store (null: none; undefined: this device's again). */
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

/** A saved draft, and the image file each of its attachments kept (attachment id → file name). */
type ParsedDraft = SavedDraft & { kept: Map<string, string> };

function parseSavedDraft(raw: string | null): ParsedDraft | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as { state?: Partial<SavedDraft> };
    const state = parsed?.state;
    if (!state || typeof state.text !== "string" || !Array.isArray(state.files)) return undefined;
    const kept = new Map<string, string>();
    const files = state.files
      .filter(
        (file): file is ComposerFile & { previewFile?: unknown } =>
          !!file && typeof file.id === "string" && typeof file.name === "string" && typeof file.part?.uri === "string",
      )
      .map(({ previewFile, ...file }) => {
        if (typeof previewFile === "string" && previewFile) kept.set(file.id, previewFile);
        // A small inline image's preview is its own data, which a checkpoint no longer keeps twice.
        return file.previewUri === undefined && file.part.uri.startsWith("data:image/") ? { ...file, previewUri: file.part.uri } : file;
      });
    const selection = state.selection;
    const validSelection =
      selection && typeof selection.hostId === "string" && typeof selection.agent === "string" ? selection : null;
    return { text: state.text, files, selection: validSelection, kept };
  } catch {
    return undefined;
  }
}

/** The image files this run made or restored: the sweep leaves them alone. */
const liveImages = new Set<string>();

/** Where the platform refused `fs`, the draft keeps no image files for the rest of the run. */
function stopImages(error: unknown): void {
  if (isRefused(error)) images = null;
}

/** A file no draft's checkpoint names is left over from a crash: removed once, when the first draft loads. */
let swept = false;
function sweepDraftImages(): void {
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
        for (const stored of parseSavedDraft(await Storage.getItem(key))?.kept.values() ?? []) referenced.add(stored);
      }
      const stale = present.filter((stored) => !referenced.has(stored) && !liveImages.has(stored));
      if (stale.length > 0) await store.remove(stale);
    } catch (error) {
      stopImages(error);
    }
  })();
}

/** What a checkpoint keeps of an attachment's image: the file its bytes are in. */
interface KeptImage {
  name: string;
  /** The `blob:` URL made for its preview this run. */
  url?: string;
}

/**
 * The checkpoint of one draft. An attachment's preview is never stored: a small inline image's is its
 * own data (parseSavedDraft restores it), and a large image's bytes are kept in a file of their own
 * (draft-images.ts), written when it is attached, off the write below, and named in the checkpoint. The
 * file goes when the attachment does (removed, sent, cleared, discarded). `onPreview` is told the short
 * URL that replaces the full data URI once the file is written, and when a restored preview has loaded.
 */
function draftCheckpoint(key: string, options: { onPreview?: (id: string, url: string) => void; kept?: Map<string, KeptImage> } = {}) {
  const name = DRAFT_STORAGE_PREFIX + key;
  let pending: SavedDraft | null | undefined; // undefined: nothing pending; null: a clear
  let latest: SavedDraft | undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastWriteAt = -Infinity;
  let kept = options.kept ?? new Map<string, KeptImage>();
  const keeping = new Map<string, Promise<void>>();
  let ids = new Set<string>();
  let trackedFiles: readonly ComposerFile[] | null | undefined;

  const compact = (draft: SavedDraft): SavedDraft => ({
    ...draft,
    files: draft.files.map((file) => {
      const { previewUri, ...rest } = file;
      void previewUri;
      const image = kept.get(file.id);
      return (image ? { ...rest, previewFile: image.name } : rest) as ComposerFile;
    }),
  });
  const writeNow = async () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const value = pending;
    pending = undefined;
    if (value === undefined) return;
    lastWriteAt = Date.now();
    if (value === null) await Storage.removeItem(name);
    else await Storage.setItem(name, JSON.stringify({ state: compact(value), version: 0 }));
  };
  const schedule = () => {
    if (timer) return;
    const wait = Math.max(0, DRAFT_PERSIST_INTERVAL_MS - (Date.now() - lastWriteAt));
    timer = setTimeout(() => void writeNow(), wait);
  };
  // Waits for the image files being written, so a flush stores their names too.
  const settled = async () => {
    await Promise.all([...keeping.values()]);
    await writeNow();
  };

  const wantsFile = (file: ComposerFile) => !!file.previewUri?.startsWith("data:") && file.part.uri !== file.previewUri;
  function drop(id: string) {
    const image = kept.get(id);
    if (!image) return;
    kept.delete(id);
    liveImages.delete(image.name);
    if (image.url) releasePreview(image.url);
    void draftImages()?.remove([image.name]).catch(stopImages);
  }
  function keep(file: ComposerFile) {
    const store = draftImages();
    const uri = file.previewUri;
    if (!store || !uri || kept.has(file.id) || keeping.has(file.id)) return;
    const stored = imageFileName(file.id);
    const task = (async () => {
      await Promise.resolve(); // Out of the caller's turn: typing is never held up by the file.
      const bytes = dataUriBytes(uri);
      if (!bytes) return;
      liveImages.add(stored);
      await store.write(stored, bytes);
      if (!ids.has(file.id)) {
        liveImages.delete(stored);
        await store.remove([stored]);
        return;
      }
      const image: KeptImage = { name: stored };
      kept.set(file.id, image);
      if (options.onPreview) {
        image.url = previewUrl(bytes, file.mimeType);
        options.onPreview(file.id, image.url);
      }
      // The next checkpoint names the file.
      if (pending === undefined && latest) pending = latest;
      schedule();
    })()
      .catch((error: unknown) => {
        liveImages.delete(stored);
        stopImages(error);
      })
      .finally(() => keeping.delete(file.id));
    keeping.set(file.id, task);
  }
  function track(files: readonly ComposerFile[] | null) {
    trackedFiles = files;
    ids = new Set(files?.map((file) => file.id));
    for (const file of files ?? []) if (wantsFile(file)) keep(file);
    for (const id of [...kept.keys()]) if (!ids.has(id)) drop(id);
  }

  return {
    read: async () => {
      // A route can remount before the coalesced write has reached storage.
      await settled();
      const raw = await Storage.getItem(name);
      const saved = parseSavedDraft(raw);
      for (const [id, stored] of saved?.kept ?? []) {
        kept.set(id, { name: stored });
        liveImages.add(stored);
      }
      // A value an earlier build wrote with the preview copies is compacted once, on its first read.
      if (saved && raw?.includes('"previewUri"')) {
        try {
          await Storage.setItem(name, JSON.stringify({ state: compact(saved), version: 0 }));
        } catch {
          // Kept as it is: the next change writes the compact form.
        }
      }
      return saved;
    },
    write: (draft: SavedDraft) => {
      pending = draft;
      // Kept so an image file that finishes writing later can schedule a checkpoint naming it.
      latest = draft;
      // Typing replaces only the text; the attachment list is the same array and need not be scanned.
      if (draft.files !== trackedFiles) track(draft.files);
      schedule();
    },
    clear: () => {
      pending = null;
      latest = undefined;
      if (trackedFiles !== null) track(null);
      return writeNow();
    },
    flush: settled,
    /** Loads the preview of each restored image that has a file and none yet, off the hydration's path. */
    restorePreviews: async (files: readonly ComposerFile[]) => {
      const store = draftImages();
      if (!store || !options.onPreview) return;
      for (const file of files) {
        const image = kept.get(file.id);
        if (!image || image.url || file.previewUri) continue;
        try {
          const bytes = await store.read(image.name);
          if (!ids.has(file.id) || kept.get(file.id) !== image) continue;
          if (!bytes) {
            // The file is gone: the next checkpoint no longer names it.
            kept.delete(file.id);
            liveImages.delete(image.name);
            continue;
          }
          image.url = previewUrl(bytes, file.mimeType);
          options.onPreview(file.id, image.url);
        } catch (error) {
          stopImages(error);
        }
      }
    },
    /** The files go with the draft to another key (moveTo): the next checkpoint owns them. */
    handOver: () => {
      const given = kept;
      kept = new Map();
      return given;
    },
    /** The draft closed: its preview URLs go, its files stay for the next open. */
    release: () => {
      for (const image of kept.values()) {
        if (image.url) releasePreview(image.url);
        image.url = undefined;
      }
    },
  };
}

// ---- the draft ----

export type ComposerDraft = ReturnType<typeof openComposerDraft>;

export function openComposerDraft(options: { sessionID: string; draftKey?: string; prompt: Admit }) {
  const initial: DraftState = {
    hydrated: !options.draftKey,
    draftSelection: null,
    discarded: false,
    text: "",
    files: [],
    attachmentError: undefined,
    replacement: 0,
    submission: { kind: "idle" },
    canSend: false,
    canRetry: false,
    writable: false,
  };
  const state = signal<DraftState>(initial);
  // One signal per field: typing changes text only, so bindings of files/submission/replacement stay still.
  const textSignal = signal(initial.text);
  const filesSignal = signal(initial.files);
  const submissionSignal = signal<SubmissionState>(initial.submission);
  const canSendSignal = signal(initial.canSend);
  const canRetrySignal = signal(initial.canRetry);
  const hydratedSignal = signal(initial.hydrated);
  const replacementSignal = signal(initial.replacement);
  const draftSelectionSignal = signal(initial.draftSelection);
  const attachmentErrorSignal = signal(initial.attachmentError);
  let snapshot = state();
  let checkpoint = options.draftKey ? draftCheckpoint(options.draftKey, { onPreview: adoptPreview }) : null;
  let sessionID = options.sessionID;
  let prompt = options.prompt;
  const mounted: Admit[] = [];
  let currentAttempt: Attempt | undefined;
  let hydrating = !!checkpoint;
  let filesEdited = false;
  let selectionEdited = false;
  let holds = 0;
  let revision = 0;
  let textRevision = 0;
  let failed: Attempt | undefined;
  let active: AbortController | undefined;
  let closed = false;

  function save(next: DraftState) {
    if (!checkpoint) return;
    if (next.text || next.files.length || next.draftSelection)
      checkpoint.write({ text: next.text, files: next.files, selection: next.draftSelection });
    else void checkpoint.clear();
  }

  function publish(next: DraftState) {
    if (closed) return;
    snapshot = {
      ...next,
      canSend:
        !hydrating &&
        !holds &&
        next.writable &&
        (next.submission.kind === "idle" || (next.submission.kind === "failed" && failed?.revision !== revision)) &&
        (/\S/.test(next.text) || next.files.length > 0),
      canRetry: !holds && next.writable && next.submission.kind === "failed" && failed?.revision === revision,
    };
    if (!hydrating) save(snapshot);
    batch(() => {
      state.set(snapshot);
      textSignal.set(snapshot.text);
      filesSignal.set(snapshot.files);
      submissionSignal.set(snapshot.submission);
      canSendSignal.set(snapshot.canSend);
      canRetrySignal.set(snapshot.canRetry);
      hydratedSignal.set(snapshot.hydrated);
      replacementSignal.set(snapshot.replacement);
      draftSelectionSignal.set(snapshot.draftSelection);
      attachmentErrorSignal.set(snapshot.attachmentError);
    });
  }

  // A large image's preview is the short URL of its file, in place of its full data URI (a restored image's, once it has loaded).
  function adoptPreview(id: string, url: string) {
    if (closed || !snapshot.files.some((file) => file.id === id)) return;
    publish({ ...snapshot, files: snapshot.files.map((file) => (file.id === id ? { ...file, previewUri: url } : file)) });
  }

  function replaceText(text: string) {
    textRevision++;
    revision++;
    publish({ ...snapshot, text, replacement: snapshot.replacement + 1 });
  }

  async function submit(attempt: Attempt): Promise<boolean> {
    const controller = new AbortController();
    active = controller;
    currentAttempt = attempt;
    publish({ ...snapshot, submission: { kind: "sending" } });
    try {
      if (attempt.beforeSend) {
        await attempt.beforeSend({ signal: controller.signal });
        attempt.beforeSend = undefined;
      }
      await (attempt.admit ?? prompt)(attempt.input, { signal: controller.signal });
      if (closed) return false;
      failed = undefined;
      // Text typed while the send was in flight stays, without the sent text in front of it; an edit inside the sent text keeps all.
      if (textRevision === attempt.textRevision) replaceText("");
      else if (attempt.text && snapshot.text.startsWith(attempt.text)) replaceText(snapshot.text.slice(attempt.text.length));
      const sentFiles = new Set(attempt.fileIDs);
      publish({
        ...snapshot,
        files: snapshot.files.filter((file) => !sentFiles.has(file.id)),
        attachmentError: undefined,
        submission: { kind: "idle" },
      });
      return true;
    } catch (error) {
      failed = attempt;
      publish({
        ...snapshot,
        replacement: revision === attempt.revision ? snapshot.replacement + 1 : snapshot.replacement,
        submission: { kind: "failed", error },
      });
      return false;
    } finally {
      if (active === controller) {
        active = undefined;
        currentAttempt = undefined;
      }
    }
  }

  const ready: Promise<void> = checkpoint
    ? checkpoint.read().then((saved) => {
        hydrating = false;
        const text = textRevision === 0 ? (saved?.text ?? snapshot.text) : snapshot.text;
        const files = filesEdited ? snapshot.files : (saved?.files ?? snapshot.files);
        const draftSelection = selectionEdited ? snapshot.draftSelection : (saved?.selection ?? null);
        publish({ ...snapshot, hydrated: true, text, files, draftSelection, replacement: snapshot.replacement + 1 });
        // After the first frame of the draft: the restored images' previews read their files, and files no draft names go.
        void checkpoint?.restorePreviews(snapshot.files);
        sweepDraftImages();
      })
    : Promise.resolve();

  return {
    ready,
    /** The whole state (tracked). Prefer the field accessors below in bindings. */
    state: state as Accessor<DraftState>,
    getSnapshot: () => snapshot,
    text: textSignal,
    files: filesSignal,
    submission: submissionSignal,
    canSend: canSendSignal,
    canRetry: canRetrySignal,
    hydrated: hydratedSignal,
    replacement: replacementSignal,
    draftSelection: draftSelectionSignal,
    attachmentError: attachmentErrorSignal,
    setPrompt(next: Admit) {
      prompt = next;
    },
    /**
     * A composer showing this draft mounts `next` as its prompt until the remover runs (its
     * unmount). Mounts stack: the newest wins, and removing it falls back to the newest still
     * mounted, else the refusing prompt — so the draft (kept for the app's life) never keeps an
     * unmounted composer's prompt, which captures that mount's screen, while a composer of the
     * same session that is still mounted keeps sending through its own prompt.
     */
    mountPrompt(next: Admit): () => void {
      mounted.push(next);
      prompt = next;
      return () => {
        const at = mounted.indexOf(next);
        if (at >= 0) mounted.splice(at, 1);
        if (prompt === next) prompt = mounted.at(-1) ?? refusingPrompt;
      };
    },
    /** A new session's draft becomes the created session's. */
    moveTo(targetSessionID: string, draftKey: string) {
      sessionID = targetSessionID;
      if (currentAttempt) currentAttempt.input = { ...currentAttempt.input, sessionID };
      if (failed) failed.input = { ...failed.input, sessionID };
      // The image files go with the draft to its new key.
      const kept = checkpoint?.handOver();
      if (checkpoint) void checkpoint.clear();
      checkpoint = draftCheckpoint(draftKey, { onPreview: adoptPreview, kept });
      snapshot = { ...snapshot, draftSelection: null };
      checkpoint.write({ text: snapshot.text, files: snapshot.files });
    },
    setDraftSelection(selection: DraftSelection) {
      if (closed || JSON.stringify(selection) === JSON.stringify(snapshot.draftSelection)) return;
      selectionEdited = true;
      publish({ ...snapshot, draftSelection: selection, discarded: false });
    },
    hold() {
      holds++;
      publish(snapshot);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds--;
        publish(snapshot);
      };
    },
    setWritable(writable: boolean) {
      if (snapshot.writable !== writable) publish({ ...snapshot, writable });
    },
    setText(text: string) {
      if (text === snapshot.text) return;
      textRevision++;
      revision++;
      publish({ ...snapshot, text, discarded: false });
    },
    replaceText,
    setAttachmentError(error: unknown) {
      publish({ ...snapshot, attachmentError: error });
    },
    addFiles(files: ComposerFile[]) {
      filesEdited = true;
      assertPromptFileSize([...snapshot.files, ...files].reduce((total, file) => total + file.size, 0), "This selection");
      revision++;
      publish({ ...snapshot, files: [...snapshot.files, ...files], attachmentError: undefined, discarded: false });
    },
    removeFile(id: string) {
      filesEdited = true;
      revision++;
      publish({ ...snapshot, files: snapshot.files.filter((file) => file.id !== id) });
    },
    discardFailed() {
      if (closed || snapshot.submission.kind !== "failed") return;
      failed = undefined;
      publish({ ...snapshot, submission: { kind: "idle" } });
    },
    discard() {
      if (closed || snapshot.submission.kind === "sending") return;
      failed = undefined;
      revision++;
      textRevision++;
      filesEdited = true;
      selectionEdited = true;
      publish({
        ...snapshot,
        text: "",
        files: [],
        draftSelection: null,
        discarded: true,
        attachmentError: undefined,
        replacement: snapshot.replacement + 1,
        submission: { kind: "idle" },
      });
    },
    /** Sends the draft; resolves whether it went out. `admit` replaces the prompt call (commands, queue first). */
    send(delivery?: "steer" | "queue", beforeSend?: Attempt["beforeSend"], admit?: Admit): Promise<boolean> {
      if (closed || !snapshot.canSend) return Promise.resolve(false);
      try {
        assertPromptSize(snapshot.text.trim(), snapshot.files);
      } catch (error) {
        publish({ ...snapshot, attachmentError: error });
        return Promise.resolve(false);
      }
      return submit({
        input: {
          sessionID,
          id: createMessageID(),
          text: snapshot.text.trim(),
          files: snapshot.files.map((file) => file.part),
          ...(delivery ? { delivery } : {}),
        },
        revision,
        textRevision,
        text: snapshot.text,
        beforeSend,
        admit,
        fileIDs: snapshot.files.map((file) => file.id),
      });
    },
    retry(): Promise<boolean> {
      if (closed || holds || !snapshot.writable || snapshot.submission.kind !== "failed" || !failed) return Promise.resolve(false);
      return submit(failed);
    },
    flush: () => ready.then(() => checkpoint?.flush()),
    close({ discard = false }: { discard?: boolean } = {}) {
      if (checkpoint) {
        if (discard) void checkpoint.clear();
        else void ready.then(() => checkpoint?.flush()).then(() => checkpoint?.release());
      }
      closed = true;
      active?.abort();
    },
  };
}

// ---- one live draft per session ----

const drafts = new Map<string, ComposerDraft>();

export function draftKey(hostId: string, sessionId: string): string {
  return JSON.stringify([hostId, sessionId]);
}

/** The session's draft, shared by every composer that shows it and kept for the app's life. */
export function sessionDraft(hostId: string, sessionId: string, prompt: Admit): ComposerDraft {
  const key = draftKey(hostId, sessionId);
  let draft = drafts.get(key);
  if (!draft) {
    draft = openComposerDraft({ sessionID: sessionId, draftKey: key, prompt });
    drafts.set(key, draft);
  } else draft.setPrompt(prompt);
  return draft;
}

/**
 * The session's draft for a caller that adds to it without sending (Add to chat): a mounted
 * composer's draft keeps its prompt; a new one refuses to send until a composer adopts it.
 */
export function draftForAttachment(hostId: string, sessionId: string): ComposerDraft {
  return (
    drafts.get(draftKey(hostId, sessionId)) ??
    sessionDraft(hostId, sessionId, refusingPrompt)
  );
}

const newSessionSourceID = (draftId = "") => `new-workspace:${draftId}`;

/** The copied setup for a specific New session draft. */
export interface NewDraftSetup {
  agent?: string;
  model?: ModelRef | null;
  permissions?: PermissionRule[];
}

/**
 * Writes a fresh draft and returns the route that opens it, as in prepareTranscriptFork.
 * Navigate to the route after the action succeeds; it never borrows the host's default draft.
 */
export async function prepareNewSessionDraft(input: {
  hostId: string;
  folder: string;
  attachments?: readonly ComposerFile[];
  setup?: NewDraftSetup;
}): Promise<RouteOf<"new">> {
  const { hostId, folder, setup } = input;
  const files = [...(input.attachments ?? [])];
  assertPromptFileSize(files.reduce((total, file) => total + file.size, 0), "This selection");
  const draftId = `draft_${createMessageID()}`;
  const checkpoint = draftCheckpoint(draftKey(hostId, newSessionSourceID(draftId)));
  const selection = setup
    ? { hostId, agent: setup.agent ?? "", model: setup.model ?? null, permissions: setup.permissions }
    : undefined;
  checkpoint.write({ text: "", files, selection });
  await checkpoint.flush();
  return { kind: "new", hostId, folder, draftId };
}

/**
 * Saves `text` as the draft of a session nobody has opened yet (the Board's Start session fills the prompt it suggests).
 * The composer that opens the session restores it, as any saved draft; nothing is sent.
 */
export async function prefillSessionDraft(hostId: string, sessionId: string, text: string): Promise<void> {
  const checkpoint = draftCheckpoint(draftKey(hostId, sessionId));
  checkpoint.write({ text, files: [] });
  await checkpoint.flush();
}

/** The New session draft for this host and draft id (the host's default draft when omitted). */
export function newSessionDraft(hostId: string, prompt: Admit, draftId?: string) {
  const sourceID = newSessionSourceID(draftId);
  const model = sessionDraft(hostId, sourceID, prompt);
  return {
    model,
    /** The id the draft is sent under until it has a session: what its `#` picks are kept under. */
    sourceID,
    /** Creation hands the same pending prompt to the created session. */
    adopt(target: { hostId: string; sessionId: string }) {
      const key = draftKey(hostId, sourceID);
      if (drafts.get(key) !== model) return;
      const targetKey = draftKey(target.hostId, target.sessionId);
      model.moveTo(target.sessionId, targetKey);
      drafts.delete(key);
      drafts.set(targetKey, model);
    },
  };
}

/** Writes every pending draft checkpoint (on quit / window close). */
export async function flushComposerDrafts(): Promise<void> {
  await Promise.all([...drafts.values()].map((draft) => draft.flush()));
}

/** Tests: forget the live drafts. */
export function resetComposerDrafts(): void {
  for (const draft of drafts.values()) draft.close();
  drafts.clear();
}
