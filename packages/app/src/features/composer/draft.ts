// The composer's draft: text, files, the chosen agent/model of a new session, and the send attempt.
// One live draft per session for the app's life; the `@hoorse:draft:<key>` checkpoint is written at most every 200 ms.
// Reads are signals, so a binding re-renders only what it reads. Picker preparation lives in attachments.ts.
import { batch, effect, signal, type Signal, Storage, untracked, type Accessor } from "nsh";
import type { RouteOf } from "../../app";
import { assertPromptFileSize, assertPromptSize, type Core, createMessageID, type ModelRef, type PermissionRule, type PromptFile } from "../../core";
import { eventSessionID } from "../../core/model/reducer";
import type { ComposerFile } from "./logic/state";
import { DRAFT_STORAGE_PREFIX, draftCheckpoint, draftImages, parseSavedDraft, stopImages, sweepDraftImages } from "./draft-checkpoint";

export { DRAFT_STORAGE_PREFIX, useDraftImages } from "./draft-checkpoint";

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
  /** A file that was asked for is still being read (`hold`): the draft does not send without it. */
  holding: boolean;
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
    holding: false,
    writable: false,
  };
  // A signal per field: typing changes text only, so bindings of files/submission/replacement stay still. Not computed
  // values of the state: the composer that opens a draft would own them, and the draft outlives it.
  const fields = Object.fromEntries(Object.entries(initial).map(([key, value]) => [key, signal<unknown>(value)])) as unknown as {
    readonly [Key in keyof DraftState]: Signal<DraftState[Key]>;
  };
  let snapshot = initial;
  const checkpointOf = (key: string) => draftCheckpoint(key, { onPreview: adoptPreview, onError: unsaved, onSaved: savedAgain });
  let unsavedError: Error | undefined;
  let checkpoint = options.draftKey ? checkpointOf(options.draftKey) : null;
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
    if (next.discarded) void checkpoint.clear().catch(() => {});
    else checkpoint.write({ text: next.text, files: next.files, selection: next.draftSelection });
  }

  /** Storage refused the checkpoint (it is full): the draft stays as it is, and says it is not saved. */
  function unsaved(error: unknown) {
    console.warn("Composer draft could not be saved", error);
    unsavedError = new Error("This draft could not be saved on this device. It is lost if the app closes.");
    publish({ ...snapshot, attachmentError: unsavedError });
  }

  function savedAgain() {
    if (snapshot.attachmentError === unsavedError) publish({ ...snapshot, attachmentError: undefined });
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
      holding: holds > 0,
    };
    if (!hydrating) save(snapshot);
    batch(() => {
      for (const [key, value] of Object.entries(snapshot) as [keyof DraftState, never][])
        if (untracked(fields[key]) !== value) fields[key].set(value);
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
        // A file added while the draft loaded (Add to chat) joins the saved ones.
        const files = !saved || snapshot.discarded ? snapshot.files : filesEdited ? [...saved.files, ...snapshot.files] : saved.files;
        const draftSelection = selectionEdited ? snapshot.draftSelection : (saved?.selection ?? null);
        const attachmentError = saved?.lost.length
          ? new Error(`Could not restore ${saved.lost.join(", ")} from this draft.`)
          : snapshot.attachmentError;
        publish({ ...snapshot, hydrated: true, text, files, draftSelection, attachmentError, replacement: snapshot.replacement + 1 });
        // After the first frame of the draft: the restored images' previews read their files, and files no draft names go.
        void checkpoint?.restorePreviews(snapshot.files);
        sweepDraftImages();
      })
    : Promise.resolve();

  return {
    ready,
    getSnapshot: () => snapshot,
    ...(fields as { readonly [Key in keyof DraftState]: Accessor<DraftState[Key]> }),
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
      // The attachments' files go with the draft to its new key.
      if (checkpoint) checkpoint.move(draftKey);
      else checkpoint = checkpointOf(draftKey);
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
    // A refused write is already on the draft (`unsaved`).
    flush: () => ready.then(() => checkpoint?.flush()).catch(() => {}),
    close({ discard = false }: { discard?: boolean } = {}) {
      if (checkpoint) {
        if (discard) void checkpoint.clear().catch(() => {});
        else void ready.then(() => checkpoint?.flush()).catch(() => {}).then(() => checkpoint?.release());
      }
      closed = true;
      active?.abort();
    },
  };
}

// ---- one live draft per session ----

const drafts = new Map<string, ComposerDraft>();

/** A deleted session's draft goes, live or only stored, with its files: nothing can open that session again. */
async function forgetSessionDraft(hostId: string, sessionId: string): Promise<void> {
  const key = draftKey(hostId, sessionId);
  const name = DRAFT_STORAGE_PREFIX + key;
  const saved = parseSavedDraft(await Storage.getItem(name));
  drafts.get(key)?.close({ discard: true });
  drafts.delete(key);
  if (!saved) return;
  await Storage.removeItem(name);
  const files = [...saved.kept.values()].map((file) => file.name);
  if (files.length) await draftImages()?.remove(files).catch(stopImages);
}

/** Drops the draft of every session a host reports deleted. A deletion this device never hears of keeps its draft. */
export function useDeletedSessionDrafts(core: Core): void {
  effect(() => {
    const offs = core.hosts().map((host) =>
      host.events.subscribe((frame) => {
        if (frame.type !== "event" || frame.event.type !== "session.deleted") return;
        const sessionId = eventSessionID(frame.event);
        if (sessionId) void forgetSessionDraft(host.id, sessionId).catch((error: unknown) => console.warn("Composer draft of a deleted session could not be removed", error));
      }),
    );
    return () => offs.forEach((off) => off());
  });
}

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
