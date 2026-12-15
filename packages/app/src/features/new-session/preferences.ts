// The Agent/model a new session was last created with, per host. Picks are written to Storage in the order they are made.
//
// The permission mode is deliberately absent: a new session always starts at Full access (any stored
// mode an earlier build wrote is dropped). A value that does not parse is no preference at all.
import { signal, Storage } from "nsh";
import type { ModelRef } from "../../core";
import { isRecord } from "@hoorse/protocol/guards";

export interface HostSelection {
  agent?: string;
  model?: ModelRef | null;
}

export interface FormPreferences {
  selections?: Record<string, HostSelection>;
}

export const DEFAULT_FORM_PREFERENCES: FormPreferences = {};

function parseModel(value: unknown): ModelRef | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const { providerID, id, variant } = value;
  if (typeof providerID !== "string" || typeof id !== "string") return undefined;
  return variant === undefined ? { providerID, id } : typeof variant === "string" ? { providerID, id, variant } : undefined;
}

export function parseFormPreferences(value: unknown): FormPreferences {
  if (!isRecord(value)) return DEFAULT_FORM_PREFERENCES;
  const raw = value.selections;
  if (!isRecord(raw)) return DEFAULT_FORM_PREFERENCES;
  const selections: Record<string, HostSelection> = {};
  for (const [hostId, entry] of Object.entries(raw)) {
    if (!isRecord(entry)) continue;
    const selection: HostSelection = {};
    if (typeof entry.agent === "string") selection.agent = entry.agent;
    const model = parseModel(entry.model);
    if (model !== undefined) selection.model = model;
    selections[hostId] = selection;
  }
  return { selections };
}

export const NEW_SESSION_PREFERENCES_KEY = "@hoorse:new-session-preferences";

function parseStored(raw: string | null | undefined): FormPreferences {
  if (!raw) return DEFAULT_FORM_PREFERENCES;
  try {
    return parseFormPreferences(JSON.parse(raw));
  } catch {
    return DEFAULT_FORM_PREFERENCES;
  }
}

const preferencesState = signal<FormPreferences>(DEFAULT_FORM_PREFERENCES);
let loading: Promise<void> | null = null;

/** The selection remembered for `hostId`, once loaded. */
export function rememberedSelection(hostId: string): HostSelection | undefined {
  return preferencesState().selections?.[hostId];
}

/** Loads the stored preferences into the signal new launchers read. A failed read is retried by the next call. */
export function loadNewSessionPreferences(): Promise<FormPreferences> {
  if (!loading) {
    loading = Storage.getItem(NEW_SESSION_PREFERENCES_KEY).then(
      (raw) => {
        preferencesState.set(parseStored(raw));
      },
      (error: unknown) => {
        loading = null;
        throw error;
      },
    );
  }
  return loading.then(() => preferencesState());
}

/**
 * Saves `selection` as `hostId`'s remembered choice. The signal takes the pick at once, built from the state the
 * last pick left, so concurrent picks are all kept; a failed write still rejects, so the caller can tell the user
 * without delaying Create.
 */
export async function rememberSelection(hostId: string, selection: HostSelection): Promise<FormPreferences> {
  await loadNewSessionPreferences();
  const previous = preferencesState();
  const next = parseFormPreferences({
    ...previous,
    selections: { ...previous.selections, [hostId]: { agent: selection.agent, model: selection.model ?? null } },
  });
  preferencesState.set(next);
  await Storage.setItem(NEW_SESSION_PREFERENCES_KEY, JSON.stringify(next));
  return next;
}
