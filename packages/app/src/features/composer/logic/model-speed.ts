// Speed tiers: a model's slower and faster variants (`experimental.speed`) list under their standard
// model and are chosen with the Speed control.
import { type CatalogModel, isSelectableModel, type ModelRef, modelKey } from "../../../core";
import { resolveModelChoice } from "./agent-controls";

export interface SpeedOption {
  id: string;
  label: string;
  description?: string;
}

/** The standard model a selection stands for: its speed tier's base, or the model itself. */
export function baseModel(catalog: readonly CatalogModel[], selection: ModelRef | null | undefined): CatalogModel | undefined {
  if (!selection) return;
  const model = catalog.find((entry) => modelKey(entry) === modelKey(selection));
  const base = model?.experimental?.speed?.base;
  return (base && catalog.find((entry) => entry.providerID === model.providerID && entry.id === base && isSelectableModel(entry))) || model;
}

/** The selection's speeds, slower first, then Standard, then faster; none without tiers. */
export function modelSpeeds(catalog: readonly CatalogModel[], selection: ModelRef | null | undefined): SpeedOption[] {
  const base = baseModel(catalog, selection);
  if (!base || !isSelectableModel(base)) return [];
  const price = base.cost?.[0]?.input;
  const standard: SpeedOption = { id: base.id, label: "Standard", description: price ? "1× price" : undefined };
  const slower: SpeedOption[] = [];
  const faster: SpeedOption[] = [];
  for (const model of catalog.filter(isSelectableModel)) {
    const tier = model.experimental?.speed;
    if (model.providerID !== base.providerID || model.id === base.id || tier?.base !== base.id) continue;
    const input = model.cost?.[0]?.input;
    const ratio = price && input !== undefined ? input / price : undefined;
    const label = tier.id.charAt(0).toUpperCase() + tier.id.slice(1);
    (tier.faster ? faster : slower).push({
      id: model.id,
      label,
      description: ratio !== undefined ? `${Number(ratio.toFixed(2))}× price` : undefined,
    });
  }
  return slower.length || faster.length ? [...slower, standard, ...faster] : [];
}

/** The model a picker row selects: the current tier for its own base, else the remembered speed. */
export function pickModelAtSpeed(
  catalog: readonly CatalogModel[],
  model: ModelRef,
  current: ModelRef | null | undefined,
  rememberedID: string | undefined,
): ModelRef {
  const base = baseModel(catalog, current);
  if (current && base && modelKey(base) === modelKey(model)) return current;
  const id = modelSpeeds(catalog, model).some((option) => option.id === rememberedID) ? (rememberedID ?? model.id) : model.id;
  return resolveModelChoice({ providerID: model.providerID, id }, catalog);
}
