// Agents and models.
import { compareText } from "../collate";
import type { Agent, CatalogModel, ModelRef, Provider } from "../types";

type ModelIdentity = Pick<CatalogModel, "providerID" | "id">;
type ModelChoice = ModelIdentity & Pick<CatalogModel, "status" | "enabled" | "experimental">;

export const modelKey = (model: ModelIdentity) => `${model.providerID}/${model.id}`;

/** Keep deprecated entries for reference labels, not as choices for new model selections. */
export function isSelectableModel(model: Pick<CatalogModel, "status" | "enabled">): boolean {
  return model.enabled !== false && model.status !== "deprecated";
}

/** Selectable models, without a fast variant whose standard model is listed too. */
export function selectableModels<Model extends ModelChoice>(catalog: readonly Model[]): Model[] {
  const choices = catalog.filter(isSelectableModel);
  const keys = new Set(choices.map(modelKey));
  return choices.filter((model) => {
    const base = model.experimental?.speed?.base;
    return !base || base === model.id || !keys.has(modelKey({ providerID: model.providerID, id: base }));
  });
}

const compareBase = (a: string, b: string) => compareText(a, b, { sensitivity: "base" });

/** Provider display name, then model name, ignoring case and "(latest)". */
export function compareModelOrder(a: { provider: string; name: string }, b: { provider: string; name: string }) {
  return (
    compareBase(a.provider, b.provider) ||
    compareBase(a.name.replace("(latest)", "").trim(), b.name.replace("(latest)", "").trim())
  );
}

export interface ModelGroup {
  id: string;
  name: string;
  models: CatalogModel[];
}

/** The picker's groups: one per provider, in provider-name order. */
export function groupModels(models: readonly CatalogModel[], providers: readonly Pick<Provider, "id" | "name">[]): ModelGroup[] {
  const names = new Map(providers.map((provider) => [provider.id, provider.name]));
  const providerName = (model: CatalogModel) => names.get(model.providerID) ?? model.providerID;
  const groups = new Map<string, ModelGroup>();
  const sorted = selectableModels(models).sort((a, b) =>
    compareModelOrder({ provider: providerName(a), name: a.name }, { provider: providerName(b), name: b.name }),
  );
  for (const model of sorted) {
    let group = groups.get(model.providerID);
    if (!group) {
      group = { id: model.providerID, name: providerName(model), models: [] };
      groups.set(model.providerID, group);
    }
    group.models.push(model);
  }
  return [...groups.values()];
}

/** Agents a picker offers: not hidden, and not subagent-only. */
export function visibleAgents(agents: readonly Agent[]): Agent[] {
  return agents.filter((agent) => !agent.hidden && agent.mode !== "subagent");
}

function findModel(model: ModelRef, catalog: readonly CatalogModel[]) {
  return catalog.find((choice) => choice.providerID === model.providerID && choice.id === model.id);
}

function resolveFallbackDefault(model: ModelRef | null, catalog: readonly CatalogModel[], choices: readonly CatalogModel[]) {
  if (!model) return;
  if (findModel(model, choices)) return model;
  const entry = findModel(model, catalog);
  const base = entry?.experimental?.speed?.base;
  if (entry && isSelectableModel(entry) && base) {
    const standard = { ...model, id: base };
    if (findModel(standard, choices)) return standard;
  }
  return undefined;
}

/**
 * How long the host's model catalog read for the New session form vouches for the model Create
 * sends. Past it, Create reads the catalog again, because a host can drop a model, such as a retired
 * Claude alias, between the form's read and Create.
 */
export const MODEL_VERIFICATION_MS = 60_000;
/** Create can wait between its press and its request, so the request judges the read's age. */
export function isModelVerificationFresh(verifiedAt: number | null | undefined) {
  return verifiedAt !== undefined && verifiedAt !== null && Date.now() - verifiedAt < MODEL_VERIFICATION_MS;
}

export function isAvailableModel(model: ModelRef, catalog: readonly CatalogModel[]) {
  const entry = findModel(model, catalog);
  return entry !== undefined && isSelectableModel(entry);
}

function words(value: string | undefined) {
  return (value ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function namesModel(alias: string, choice: CatalogModel) {
  const wanted = words(alias);
  const known = new Set([choice.id, choice.family, choice.name].flatMap(words));
  return wanted.length > 0 && wanted.every((word) => known.has(word));
}

/**
 * Keep a selectable saved model. Otherwise try a unique alias, the host default, then the first
 * selectable entry in picker order. Keep an unresolved reference only while the catalog offers
 * nothing selectable (not read yet, or nothing to fall back to), but never send a known
 * deprecated model on create.
 */
export function resolveAvailableModel(input: {
  model: ModelRef;
  catalog: readonly CatalogModel[];
  providers: readonly Provider[];
  /** `undefined` until the host's default has been read; `null` when it has none. */
  defaultModel: ModelRef | null | undefined;
}): ModelRef | undefined {
  const { model, catalog, providers, defaultModel } = input;
  const entry = findModel(model, catalog);
  if (entry && isSelectableModel(entry)) return model;
  const unresolved = entry?.status === "deprecated" ? undefined : model;
  const choices = selectableModels(catalog);
  const aliased = choices.filter((choice) => choice.providerID === model.providerID && namesModel(model.id, choice));
  const [alias] = aliased;
  if (alias && aliased.length === 1) return { ...model, id: alias.id };
  // A read catalog with selectable entries settles an absent saved model even while the default
  // read is still out: keeping the unresolved reference would show and send a model the host
  // no longer lists.
  if (defaultModel === undefined && choices.length === 0) return unresolved;
  const fallback =
    defaultModel === undefined ? undefined : resolveFallbackDefault(defaultModel, catalog, choices);
  if (fallback) return fallback;
  const names = new Map(providers.map((provider) => [provider.id, provider.name]));
  const label = (choice: CatalogModel) => ({ provider: names.get(choice.providerID) ?? choice.providerID, name: choice.name });
  const first = choices.sort((x, y) => compareModelOrder(label(x), label(y)))[0];
  return first ? { providerID: first.providerID, id: first.id } : unresolved;
}