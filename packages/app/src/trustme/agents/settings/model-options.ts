// The models an agent can run: the instance's own (`claude-agent/*`, and Gemini 4 Neon, Gemini Helium and Gemini 4 Hydrogen, the models the plugin leaves of `google`) with their thinking levels.
import type { CatalogModel } from "../../../core";

export interface ModelChoice {
  /** `provider/model`. */
  id: string;
  label: string;
  /** Thinking levels, lowest first; empty when the model has none. */
  variants: string[];
}

export const DEFAULT_MODEL_ID = "claude-agent/claude-sonnet-5-6";
const LEVELS = ["low", "medium", "high", "xhigh"];
const PROVIDERS = new Set(["claude-agent", "google"]);

/** What an instance offers when its catalog can't be read (the Trustme instance's own models). */
export const FALLBACK_MODELS: readonly ModelChoice[] = [
  { id: "claude-agent/claude-opus-5-6", label: "Claude Opus 5.6", variants: LEVELS },
  { id: "claude-agent/claude-sonnet-5-6", label: "Claude Sonnet 5.6", variants: LEVELS },
  { id: "claude-agent/claude-haiku-5-5", label: "Claude Haiku 5.5", variants: LEVELS },
  { id: "google/gemini-4-neon", label: "Gemini 4 Neon", variants: LEVELS },
  { id: "google/gemini-helium", label: "Gemini Helium", variants: LEVELS },
  { id: "google/gemini-4-hydrogen", label: "Gemini 4 Hydrogen", variants: LEVELS },
];

/** `provider/model#variant` → its model and thinking level. */
export function splitModel(value: string): { id: string; variant?: string } {
  const hash = value.indexOf("#");
  return hash < 0 ? { id: value } : { id: value.slice(0, hash), variant: value.slice(hash + 1) };
}

export function joinModel(id: string, variant?: string): string {
  return variant ? `${id}#${variant}` : id;
}

export function choicesFromCatalog(catalog: readonly CatalogModel[] | undefined): ModelChoice[] {
  const rows = (catalog ?? []).filter((model) => PROVIDERS.has(model.providerID) && model.enabled !== false);
  if (rows.length === 0) return [...FALLBACK_MODELS];
  return rows.map((model) => ({
    id: `${model.providerID}/${model.id}`,
    label: model.name || model.id,
    variants: (model.variants ?? []).map((variant) => variant.id),
  }));
}

/** The choices, plus the agent's current model when the instance no longer lists it (so it still shows). */
export function withCurrent(choices: readonly ModelChoice[], current: string): ModelChoice[] {
  const { id } = splitModel(current);
  if (choices.some((choice) => choice.id === id)) return [...choices];
  return [...choices, { id, label: id.slice(id.indexOf("/") + 1), variants: [] }];
}