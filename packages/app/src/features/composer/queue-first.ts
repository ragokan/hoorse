// Queue first: a follow-up ahead of the queued prompts. The cleanup journal is durable: one task per host and
// session, kept in Storage.
// OpenCode has no inbox reorder: the new prompt and copies of every queued prompt are admitted
// again in order, then the originals are cancelled. Only idempotent cancels survive admission.
import { type Accessor, signal, Storage, untracked } from "nsh";
import { createMessageID, type HostStore, type InboxItem, inboxSender, isNotFound, type PromptFile, type SkillAttachment } from "../../core";

type QueuedPrompt = Extract<InboxItem, { type: "user" }>;

interface QueueRewritePair {
  original: string;
  copy: string;
  cancelling?: boolean;
}
export type QueueCleanupJournal = { kind: "cancel"; pairs: QueueRewritePair[] } | { kind: "withdraw"; ids: string[] };

export interface QueueCleanupStorage {
  read(): Promise<QueueCleanupJournal | null>;
  write(value: QueueCleanupJournal | null): Promise<void>;
}

export interface QueueCleanupSnapshot {
  pending: boolean;
  running: boolean;
  error: unknown;
}

/** The prompt Queue first admits: the draft's submission, routed (skills from /skill mentions). */
export interface QueueFirstPrompt {
  id: string;
  sessionID: string;
  text: string;
  files: PromptFile[];
  skills?: SkillAttachment[];
}

/** Only idempotent native cleanup survives admission; no prompt payload is stored or resent here. */
export function openQueueCleanup(host: HostStore, sessionID: string, storage: QueueCleanupStorage) {
  let journal: QueueCleanupJournal | null = null;
  const state = signal<QueueCleanupSnapshot>({ pending: false, running: false, error: undefined });
  let operation: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let disposed = false;
  let loaded = false;
  function publish(running: boolean, error?: unknown) {
    const pending = !loaded || journal !== null;
    const current = untracked(state);
    if (current.pending === pending && current.running === running && current.error === error) return;
    state.set({ pending, running, error });
  }
  const cancel = (id: string) => host.cancelQueued(sessionID, id);
  async function delivered(messageID: string) {
    try {
      await host.api.getMessage(sessionID, messageID);
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      throw error;
    }
  }
  async function settle() {
    if (!loaded) {
      journal = await storage.read();
      loaded = true;
    }
    // Persist before any cleanup, including Retry after a failed storage write.
    await storage.write(journal);
    if (!journal) return;
    const inbox = await host.api.listInbox(sessionID);
    if (journal.kind === "withdraw") {
      for (const id of journal.ids) await cancel(id);
      // A sent admission can outlive a cancelled client wait. Re-list after withdrawal,
      // rather than treating a no-op cancellation as proof that it never arrived.
      const after = await host.api.listInbox(sessionID);
      for (const item of after) if (journal.ids.includes(item.id)) await cancel(item.id);
    } else {
      const queued = new Set(inbox.filter((item) => item.delivery === "queue").map((item) => item.id));
      while (journal.pairs.length) {
        const pair: QueueRewritePair = journal.pairs[0]!;
        if (!pair.cancelling && !queued.has(pair.original)) await cancel(pair.copy);
        else {
          if (!pair.cancelling) {
            const marked: QueueCleanupJournal = { kind: "cancel", pairs: [{ ...pair, cancelling: true }, ...journal.pairs.slice(1)] };
            await storage.write(marked);
            journal = marked;
          }
          await cancel(pair.original);
          // Native's cancel is a no-op if the runner won the race. Do not leave its copy queued.
          if (await delivered(pair.original)) await cancel(pair.copy);
        }
        const next: QueueCleanupJournal = { kind: "cancel", pairs: journal.pairs.slice(1) };
        await storage.write(next);
        journal = next;
      }
    }
    await storage.write(null);
    journal = null;
  }
  function retry(): Promise<void> {
    if (operation) return operation;
    clearTimeout(timer);
    if (disposed || (loaded && !journal)) return Promise.resolve();
    publish(true, untracked(state).error);
    operation = settle()
      .then(
        () => {
          attempt = 0;
          publish(false);
        },
        (error: unknown) => {
          publish(false, error);
          if (!disposed) timer = setTimeout(() => void retry(), Math.min(1_000 * 2 ** attempt++, 30_000));
        },
      )
      .finally(() => {
        operation = undefined;
      });
    return operation;
  }
  const ready = storage
    .read()
    .then((saved) => {
      journal = saved;
      loaded = true;
      publish(false);
      if (journal) void retry();
    })
    .catch((error: unknown) => {
      publish(false, error);
      timer = setTimeout(() => void retry(), 1_000);
    });
  return {
    ready,
    state: state as Accessor<QueueCleanupSnapshot>,
    async enqueue(value: QueueCleanupJournal) {
      await ready;
      if (journal) throw new Error("Finish the previous queue cleanup before queueing first.");
      journal = value;
      publish(false);
      // Accepted prompts must not return to the composer if persisting or cancelling fails.
      try {
        await storage.write(journal);
      } catch (error) {
        publish(false, error);
      }
      void retry();
    },
    retry,
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}

export type QueueCleanupTask = ReturnType<typeof openQueueCleanup>;

/** The journal as saved (zod schema): anything else throws. */
function parseJournal(raw: string): QueueCleanupJournal {
  const value = JSON.parse(raw) as Record<string, unknown> | null;
  const isText = (entry: unknown) => typeof entry === "string";
  if (value?.kind === "withdraw" && Array.isArray(value.ids) && value.ids.every(isText)) return { kind: "withdraw", ids: value.ids as string[] };
  if (
    value?.kind === "cancel" &&
    Array.isArray(value.pairs) &&
    value.pairs.every((pair: Record<string, unknown>) => isText(pair?.original) && isText(pair?.copy) && (pair.cancelling === undefined || typeof pair.cancelling === "boolean"))
  )
    return { kind: "cancel", pairs: value.pairs as QueueRewritePair[] };
  throw new Error("The saved queue cleanup is not readable.");
}

const tasks = new WeakMap<HostStore, Map<string, QueueCleanupTask>>();

/** useQueueCleanup: the session's cleanup task, shared by every composer of it, kept in Storage. */
export function queueCleanup(host: HostStore, hostId: string, sessionID: string): QueueCleanupTask {
  let sessions = tasks.get(host);
  if (!sessions) {
    sessions = new Map();
    tasks.set(host, sessions);
  }
  const existing = sessions.get(sessionID);
  if (existing) return existing;
  const key = `@hoorse:queue-cleanup:${JSON.stringify([hostId, sessionID])}`;
  const task = openQueueCleanup(host, sessionID, {
    read: async () => {
      const saved = await Storage.getItem(key);
      return saved ? parseJournal(saved) : null;
    },
    write: (value) => (value ? Storage.setItem(key, JSON.stringify(value)) : Storage.removeItem(key)),
  });
  sessions.set(sessionID, task);
  return task;
}

function storedFileUri(file: NonNullable<QueuedPrompt["payload"]["files"]>[number]) {
  if (file.source?.type === "uri") return file.source.uri;
  const loose = file as { uri?: unknown };
  return typeof loose.uri === "string" ? loose.uri : `data:${file.mime};base64,${file.data}`;
}

function copyPrompt(item: QueuedPrompt) {
  return {
    id: createMessageID(),
    text: item.payload.text,
    files: item.payload.files?.map((file) => ({
      uri: storedFileUri(file),
      name: file.name,
      source: file.source,
      description: file.description,
      mention: file.mention,
    })),
    agents: item.payload.agents,
    skills: item.payload.skills,
    metadata: item.payload.metadata,
    delivery: "queue" as const,
    resume: false,
  };
}

/** Aborts with the first of the signals; `dispose` stops listening. */
function joinSignals(...signals: AbortSignal[]) {
  const controller = new AbortController();
  const offs = signals.map((source) => {
    const abort = () => controller.abort(source.reason);
    if (source.aborted) abort();
    else source.addEventListener("abort", abort);
    return () => source.removeEventListener("abort", abort);
  });
  return { signal: controller.signal, dispose: () => offs.forEach((off) => off()) };
}

/**
 * OpenCode 2.3 has no inbox reorder operation. Like Desktop, admit replacements with resume:false
 * before cancelling originals. Once accepted, the draft resolves independently of the durable
 * cleanup task; its retries only cancel IDs, never re-admit prompts.
 */
export function queueFirstAdmission(host: HostStore, cleanup: QueueCleanupTask) {
  return async (input: QueueFirstPrompt, options: { signal: AbortSignal }): Promise<void> => {
    if (!input.id) throw new Error("Queued prompt has no message ID.");
    await cleanup.ready;
    if (untracked(cleanup.state).pending) throw new Error("Finish the previous queue cleanup before queueing first.");
    const bound = new AbortController();
    const joined = joinSignals(bound.signal, options.signal);
    const timeout = setTimeout(() => bound.abort(new Error("Queue first timed out. Retry to finish.")), 60_000);
    try {
      const signal = joined.signal;
      const pending = await host.api.listInbox(input.sessionID, signal);
      if (pending.some((item) => item.delivery === "queue" && item.type !== "user" && item.type !== "synthetic"))
        throw new Error("A queued control action must finish before queueing first.");
      // Only the user's own prompts move. Another agent's message and a system note stay where they are: a copy
      // under a new ID would lose the sender's receipt.
      const queued = pending.filter((item): item is QueuedPrompt => item.type === "user" && item.delivery === "queue" && !inboxSender(item));
      const replacements = [
        {
          id: input.id,
          text: input.text,
          ...(input.files.length ? { files: input.files } : {}),
          ...(input.skills?.length ? { skills: input.skills } : {}),
          delivery: "queue" as const,
          resume: true,
        },
        ...queued.map(copyPrompt),
      ];
      const admitted: string[] = [];
      try {
        for (const prompt of replacements) {
          signal.throwIfAborted();
          admitted.push(prompt.id);
          // Stop between admissions, not by racing a withdrawal against a sent request.
          await host.sendPrompt(input.sessionID, prompt);
        }
      } catch (error) {
        // Admission can succeed even if its acknowledgement is lost; cancel every attempted ID.
        await cleanup.enqueue({ kind: "withdraw", ids: admitted });
        throw error;
      }
      await cleanup.enqueue({
        kind: "cancel",
        pairs: queued.map((item, index) => ({ original: item.id, copy: replacements[index + 1]!.id })),
      });
    } finally {
      clearTimeout(timeout);
      joined.dispose();
    }
  };
}

export type QueueFirst = ReturnType<typeof queueFirstAdmission>;
