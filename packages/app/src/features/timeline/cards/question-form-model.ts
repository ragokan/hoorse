// The state of one question form: its answer in progress, its phase and its reply.
import { cleanup, computed, signal } from "nsh";
import { ApiError, evaluateForm, initialFormDraft, setFormText, setFormValue, toggleFormOption, type FormDraft, type FormInfo, type FormValue, type HostStore } from "../../../core/index";
import type { FormDraftSlot } from "./form-drafts";

export type Field = FormInfo["fields"][number];
export type Phase = "editing" | "replying" | "cancelling" | "done";
export type Outcome = "replied" | "cancelled";

export interface FormState {
  answer: Record<string, FormValue>;
  fields: Field[];
  values: Record<string, FormValue>;
  texts: Record<string, string>;
  /** The current question's page, kept inside the fields still active. */
  page: number;
  phase: Phase;
  outcome: Outcome | null;
  error: unknown;
  canSubmit: boolean;
}

/**
 * `openSessionForm`: the draft, the phase and the reply of one form. The draft slot is where the answer
 * in progress outlives this model (form-drafts.ts): the model seeds from it once as it opens — a saved
 * draft replaces the defaults whole, so what the user cleared stays cleared — and writes every edit and
 * its page back; the slot is cleared once the host takes the reply or the dismissal. Exported for its
 * unit test (form.test.ts).
 */
export function createFormModel(
  form: FormInfo,
  host: Pick<HostStore, "replyForm" | "cancelForm">,
  writable: () => boolean,
  slot: FormDraftSlot,
) {
  const saved = slot.read();
  const draft = signal<FormDraft>(
    saved ? { values: { ...saved.values }, texts: { ...saved.texts } } : initialFormDraft(form),
  );
  const page = signal(saved?.page ?? 0);
  const phase = signal<Phase>("editing");
  const outcome = signal<Outcome | null>(null);
  const error = signal<unknown>(null);
  let closed = false;
  cleanup(() => (closed = true));
  const state = computed((): FormState => {
    const evaluated = evaluateForm(form, draft());
    return {
      answer: evaluated.answer,
      fields: evaluated.fields,
      values: draft().values,
      texts: draft().texts,
      page: Math.min(page(), Math.max(0, evaluated.fields.length - 1)),
      phase: phase(),
      outcome: outcome(),
      error: error(),
      canSubmit: writable() && phase() === "editing" && evaluated.valid,
    };
  });
  const editable = () => !closed && phase() === "editing";
  const known = (key: string) => form.fields.some((field) => field.key === key);
  const send = async (action: "reply" | "cancel") => {
    if (!editable() || !writable() || (action === "reply" && !state().canSubmit)) return;
    const answer = state().answer;
    phase.set(action === "reply" ? "replying" : "cancelling");
    error.set(null);
    try {
      if (action === "reply") await host.replyForm(form, answer);
      else await host.cancelForm(form);
      slot.clear();
      if (closed) return;
      phase.set("done");
      outcome.set(action === "reply" ? "replied" : "cancelled");
    } catch (cause) {
      if (closed) return;
      phase.set("editing");
      // A refusal (400) says why, and sending it again would not help; anything else may pass on a second try.
      const reason = cause instanceof ApiError && cause.status === 400 ? `Could not send your response: ${cause.message}` : "Could not send your response. Try again.";
      error.set(action === "reply" ? new Error(reason) : cause);
    }
  };
  /** Writes the answer in progress (and the page) to the slot, where it outlives this model. */
  function save() {
    slot.write({ values: { ...draft().values }, texts: { ...draft().texts }, page: page() });
  }
  return {
    state,
    setValue(key: string, value: FormValue | undefined) {
      if (!editable() || !known(key)) return;
      draft.set(setFormValue(draft(), key, value));
      save();
      error.set(null);
    },
    setPage(next: number) {
      if (!editable()) return;
      page.set(next);
    },
    toggleOption(key: string, index: number) {
      if (!editable()) return;
      draft.set(toggleFormOption(form, draft(), key, index));
      save();
      error.set(null);
    },
    setText(key: string, text: string) {
      if (!editable()) return;
      draft.set(setFormText(form, draft(), key, text));
      save();
      error.set(null);
    },
    submit: () => send("reply"),
    cancel: () => send("cancel"),
  };
}
export type Model = ReturnType<typeof createFormModel>;
