// Spec local state and bindings. The viewer's own state (tabs, fields, sliders) lives in a signal
// store seeded from spec.state; shared checklists read/write through the tick RPC instead.
import { signal } from "nsh";
import {
  CHECK_OWN_PREFIX,
  checklistBinding,
  escapePointerToken,
  getByPointer,
  setByPointer,
  type GenuiElement,
  type GenuiSpec,
} from "@hoorse/protocol/trustme/genui";

export interface SpecStateStore {
  get(path: string): unknown;
  set(path: string, value: unknown): void;
  snapshot(): Readonly<Record<string, unknown>>;
}

function cloneState(initial: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> {
  if (!initial) return {};
  try {
    return JSON.parse(JSON.stringify(initial)) as Record<string, unknown>;
  } catch {
    return { ...initial };
  }
}

/** Reactive per-spec state (signals); path is a JSON Pointer. */
export function createSpecStateStore(initial?: Readonly<Record<string, unknown>>): SpecStateStore {
  const data = signal<Record<string, unknown>>(cloneState(initial));
  return {
    get(path: string): unknown {
      return getByPointer(data(), path);
    },
    set(path: string, value: unknown): void {
      const current = data();
      const next = setByPointer(current, path, value);
      data.set(typeof next === "object" && next !== null && !Array.isArray(next) ? (next as Record<string, unknown>) : {});
    },
    snapshot(): Readonly<Record<string, unknown>> {
      return data();
    },
  };
}

export function ensurePointer(path: string): string {
  return path.startsWith("/") ? path : "/" + path.split("/").map(escapePointerToken).join("/");
}

/** The state path a checklist control (Checkbox or CheckboxGroup outside a Form) writes. */
export function checklistPath(id: string, element: GenuiElement): string {
  const props = element.props ?? {};
  if (element.type === "Checkbox") {
    return (
      checklistBinding(props.defaultChecked) ??
      (typeof props.bind === "string" && props.bind ? ensurePointer(props.bind) : undefined) ??
      `${CHECK_OWN_PREFIX}/${escapePointerToken(id)}`
    );
  }
  if (element.type === "CheckboxGroup") {
    return (
      checklistBinding(props.defaultValue) ??
      (typeof props.bind === "string" && props.bind ? ensurePointer(props.bind) : undefined) ??
      `${CHECK_OWN_PREFIX}/${escapePointerToken(id)}`
    );
  }
  return fieldPath(id, element);
}

const FIELD_PREFIX: Readonly<Record<string, string>> = {
  Input: "inputs",
  DatePicker: "dates",
  Select: "selects",
  Slider: "sliders",
  RadioGroup: "radios",
};

/** The state path any field reads and writes: its bind/name, else under its kind prefix by id. */
export function fieldPath(id: string, element: GenuiElement): string {
  const props = element.props ?? {};
  if (element.type === "Checkbox")
    return (
      checklistBinding(props.defaultChecked) ??
      (typeof props.bind === "string" && props.bind ? ensurePointer(props.bind) : undefined) ??
      `${CHECK_OWN_PREFIX}/${escapePointerToken(id)}`
    );
  if (element.type === "CheckboxGroup")
    return (
      checklistBinding(props.defaultValue) ??
      (typeof props.bind === "string" && props.bind ? ensurePointer(props.bind) : undefined) ??
      `${CHECK_OWN_PREFIX}/${escapePointerToken(id)}`
    );
  if (typeof props.bind === "string" && props.bind) return ensurePointer(props.bind);
  if (typeof props.name === "string" && props.name) return "/" + props.name.split("/").map(escapePointerToken).join("/");
  return `/${FIELD_PREFIX[element.type] ?? "inputs"}/${escapePointerToken(id)}`;
}

export function textOf(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}

export function records(value: unknown): readonly Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null && !Array.isArray(item)) : [];
}

export function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/** A field's value as a decided form row shows it. */
export function fieldText(store: SpecStateStore, id: string, element: GenuiElement): string {
  const props = element.props ?? {};
  const value = store.get(fieldPath(id, element)) ?? props.value ?? props.defaultValue ?? props.defaultChecked;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.map((entry) => textOf(entry)).join(", ");
  return textOf(value);
}

/** All named controls' values in a form/card subtree, keyed by their name. */
export function collectFormValues(
  spec: GenuiSpec,
  store: SpecStateStore,
  ids: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const visit = (id: string, depth: number) => {
    if (depth > 32) return;
    const element = spec.elements[id];
    if (!element) return;
    const props = element.props ?? {};
    const name = typeof props.name === "string" && props.name ? props.name : undefined;
    if (name && element.type !== "Form" && element.type !== "Button" && element.type !== "Card") {
      const path = fieldPath(id, element);
      const value = store.get(path);
      if (value !== undefined && value !== null) out[name] = Array.isArray(value) ? [...value] : value;
    }
    for (const child of element.children ?? []) visit(child, depth + 1);
  };
  for (const id of ids) visit(id, 0);
  return out;
}

/** The text an action sends: explicit text, or the button's label. */
export function actionText(action: Record<string, unknown>, label: string): string {
  if (typeof action.text === "string" && action.text) return action.text;
  if (typeof action.params === "object" && action.params !== null) {
    const nested = (action.params as Record<string, unknown>).text;
    if (typeof nested === "string" && nested) return nested;
  }
  return label;
}
