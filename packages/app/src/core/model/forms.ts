// Question/form answering: field activation, defaults, validation and answer assembly, as pure
// functions over a draft the UI keeps in a signal.
import type { FormAnswer, FormField, FormInfo, FormValue } from "../types";

/** The editable state of a form: chosen values and free text per field key. */
export interface FormDraft {
  values: Record<string, FormValue>;
  texts: Record<string, string>;
}

function array(value: FormValue | undefined): readonly string[] {
  return Array.isArray(value) ? value : [];
}

/** OpenCode's question tool omits `required`; questions require an answer by default. */
export function formFields(form: FormInfo): FormField[] {
  return form.fields.map((field): FormField =>
    field.type === "external" || form.metadata?.kind !== "question"
      ? field
      : { ...field, required: field.required ?? true },
  );
}

function isActive(field: FormField, answer: FormAnswer) {
  if (field.type === "external" || !field.when) return true;
  return field.when.every((when) => {
    const value = answer[when.key];
    if (value === undefined) return false;
    const hit = Array.isArray(value) ? value.some((item) => item === when.value) : value === when.value;
    return when.op === "eq" ? hit : !hit;
  });
}

function isValid(field: FormField, value: FormValue | undefined, text?: string) {
  if (field.type === "external") return value === true;
  if (
    field.required &&
    (value === undefined || (typeof value === "string" && !value.trim()) || (Array.isArray(value) && !value.length))
  )
    return false;
  if ((field.type === "number" || field.type === "integer") && text?.trim())
    return typeof value === "number" && Number.isFinite(value) && (field.type !== "integer" || Number.isInteger(value));
  return true;
}

/** The initial draft: field defaults (booleans default to false). */
export function initialFormDraft(form: FormInfo): FormDraft {
  const values: Record<string, FormValue> = {};
  const texts: Record<string, string> = {};
  for (const field of formFields(form)) {
    if (field.type === "boolean" && field.default === undefined) values[field.key] = false;
    if (field.type === "external" || field.default === undefined) continue;
    values[field.key] = field.default;
    if (
      field.type === "number" ||
      field.type === "integer" ||
      (field.type === "string" && !field.options?.some((option) => option.value === field.default))
    )
      texts[field.key] = String(field.default);
    if (field.type === "string" && field.options?.length && texts[field.key]) delete values[field.key];
  }
  return { values, texts };
}

/** What the draft answers: the active fields to show, the answer to send, and whether it may be sent. */
export function evaluateForm(form: FormInfo, draft: FormDraft) {
  const answer: FormAnswer = {};
  const fields: FormField[] = [];
  let valid = true;
  for (const field of formFields(form)) {
    if (!isActive(field, answer)) continue;
    let value = draft.values[field.key];
    const text = draft.texts[field.key];
    if (field.type === "multiselect" && text?.trim()) value = [...new Set([...array(value), text.trim()])];
    if (field.type === "string" && field.options?.length && text?.trim())
      value = [value, text.trim()].filter(Boolean).join(", ");
    if (value !== undefined) answer[field.key] = value;
    if (field.type === "external" || !field.hidden) fields.push(field);
    valid &&= isValid(field, value, text);
  }
  return { answer, fields, valid };
}

/** Sets a value (undefined clears it). */
export function setFormValue(draft: FormDraft, key: string, value: FormValue | undefined): FormDraft {
  const values = { ...draft.values };
  if (value === undefined) delete values[key];
  else values[key] = value;
  return { ...draft, values };
}

/** Toggles option `index` of a choice field: multiselect adds/removes, single select picks/unpicks. */
export function toggleFormOption(form: FormInfo, draft: FormDraft, key: string, index: number): FormDraft {
  const field = form.fields.find((candidate) => candidate.key === key);
  if (!field || (field.type !== "string" && field.type !== "multiselect")) return draft;
  const option = field.options?.[index];
  if (!option) return draft;
  if (field.type === "multiselect") {
    const selected = array(draft.values[key]);
    const custom = draft.texts[key]?.trim() === option.value;
    const texts = custom ? { ...draft.texts, [key]: "" } : draft.texts;
    return setFormValue(
      { ...draft, texts },
      key,
      selected.includes(option.value) || custom
        ? selected.filter((value) => value !== option.value)
        : [...selected, option.value],
    );
  }
  return setFormValue(draft, key, draft.values[key] === option.value ? undefined : option.value);
}

/** Sets a field's free text ("Other", numbers, plain strings). */
export function setFormText(form: FormInfo, draft: FormDraft, key: string, text: string): FormDraft {
  const field = form.fields.find((candidate) => candidate.key === key);
  if (!field || field.type === "external" || field.type === "boolean") return draft;
  const next = { ...draft, texts: { ...draft.texts, [key]: text } };
  if (field.type === "multiselect" || (field.type === "string" && field.options?.length)) return next;
  if (field.type === "number" || field.type === "integer")
    return setFormValue(next, key, text.trim() ? Number(text) : undefined);
  return setFormValue(next, key, text || undefined);
}