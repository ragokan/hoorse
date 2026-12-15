// Answers in progress to pending questions, keyed by host, session and form. Leaving a chat unmounts its
// screen and takes the question card and its form model with it, so the draft lives here, outside them —
// the module singleton the composer's drafts use (features/composer/draft.ts), in memory only: a reload
// or restart clears it. The slot is cleared when the host takes the reply or the
// dismissal, settled against a session's pending forms when one is answered from another client, and
// dropped with its host; the store keeps the 32 forms edited last.
import type { FormInfo, FormValue } from "../../../core/index";

/** What the user has entered into a pending form, enough to rebuild its card where they left it. */
export interface SavedFormDraft {
  values: Record<string, FormValue>;
  texts: Record<string, string>;
  page: number;
}

/** One pending form's draft: its model reads it once as it opens and writes each edit back. */
export interface FormDraftSlot {
  read(): SavedFormDraft | undefined;
  write(draft: SavedFormDraft): void;
  clear(): void;
}

interface Entry {
  serverId: string;
  sessionID: string;
  formID: string;
  draft: SavedFormDraft;
}

/** Forms whose drafts are kept, newest edit last. A form answered elsewhere never comes back to clear its own. */
const KEPT_DRAFTS = 32;

/** The draft store (the source's createFormDrafts; a fresh one per test, the singleton below for the app). */
export function createFormDrafts() {
  const entries = new Map<string, Entry>();
  const keyOf = (serverId: string, sessionID: string, formID: string) =>
    JSON.stringify([serverId, sessionID, formID]);
  return {
    slot(serverId: string, form: Pick<FormInfo, "sessionID" | "id">): FormDraftSlot {
      const key = keyOf(serverId, form.sessionID, form.id);
      return {
        read: () => entries.get(key)?.draft,
        write(draft: SavedFormDraft) {
          entries.delete(key);
          entries.set(key, { serverId, sessionID: form.sessionID, formID: form.id, draft });
          for (const oldest of entries.keys()) {
            if (entries.size <= KEPT_DRAFTS) break;
            entries.delete(oldest);
          }
        },
        clear: () => void entries.delete(key),
      };
    },
    /** Drops the drafts of a session's forms that are no longer pending: answered or cancelled elsewhere. */
    settle(serverId: string, sessionID: string, pending: readonly string[]) {
      for (const [key, entry] of entries)
        if (
          entry.serverId === serverId &&
          entry.sessionID === sessionID &&
          !pending.includes(entry.formID)
        )
          entries.delete(key);
    },
    clearHost(serverId: string) {
      for (const [key, entry] of entries) if (entry.serverId === serverId) entries.delete(key);
    },
  };
}

export type FormDrafts = ReturnType<typeof createFormDrafts>;

/** The app's store, beside the composer's drafts: it outlives every card and chat screen. */
export const formDrafts: FormDrafts = createFormDrafts();

/** The draft slot of one pending form on one host (the card's draft prop). */
export function formDraftSlot(serverId: string, form: Pick<FormInfo, "sessionID" | "id">): FormDraftSlot {
  return formDrafts.slot(serverId, form);
}

