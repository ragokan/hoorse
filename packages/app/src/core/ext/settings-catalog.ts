// Settings → Models: the control folder's model/provider catalogs.
import type { OpenCodeApi } from "../api";
import { compareModelOrder, groupModels, selectableModels } from "../model/catalog";
import type { HostStore } from "../stores/host-store";
import type { CatalogModel, Provider } from "../types";
import { pluginRpc } from "./config";
import { formatNumber } from "./format";
import { perHost } from "./resource";
import { SettingsResource } from "./settings-resource";

// ---- Models ---------------------------------------------------------------------------------

export interface ModelGroup {
  id: string;
  name: string;
  models: CatalogModel[];
}

/** Selectable models grouped by provider, in provider-name then model-name order. */
export const MODEL_EVENTS = ["rpc.opencode-improved.config.changed", "model.updated", "provider.updated"] as const;

/** A control-folder catalog model (`ModelCatalog` requires `enabled`). */
export type SettingsModel = CatalogModel & { enabled: boolean };

function catalogModels(api: OpenCodeApi, directory: string, signal?: AbortSignal): Promise<SettingsModel[]> {
  return pluginRpc<{ data: CatalogModel[] }>(api, "catalog.model.list", {}, { directory, signal }).then((reply) =>
    reply.data.map((model) => ({ ...model, variants: model.variants ?? [], enabled: model.enabled !== false })),
  );
}
function catalogProviders(api: OpenCodeApi, directory: string, signal?: AbortSignal) {
  return pluginRpc<{ data: Provider[] }>(api, "catalog.provider.list", {}, { directory, signal }).then((reply) => reply.data);
}

/** The Models page read: the control folder's models and providers, grouped. */
export async function readModelGroups(api: OpenCodeApi, signal: AbortSignal, controlFolder: string): Promise<ModelGroup[]> {
  const [models, providers] = await Promise.all([
    catalogModels(api, controlFolder, signal),
    catalogProviders(api, controlFolder, signal),
  ]);
  return groupModels(models, providers);
}

/** The Models page's resource (shared per host). */
export const modelsSettings = perHost(
  (host: HostStore) => new SettingsResource<ModelGroup[]>(host, "models", readModelGroups, MODEL_EVENTS),
);

/** A model row's hint lines: "Context: 200,000", "Output: 64,000". */
export function modelLimits(model: Pick<CatalogModel, "limit">): string[] {
  const limits: string[] = [];
  if (model.limit && model.limit.context > 0) limits.push(`Context: ${formatNumber(model.limit.context)}`);
  if (model.limit && model.limit.output > 0) limits.push(`Output: ${formatNumber(model.limit.output)}`);
  return limits;
}

/** A model row's thinking levels: "low · medium · high", or null without any. */
export function modelVariantsLabel(model: Pick<CatalogModel, "variants">): string | null {
  return model.variants?.length ? model.variants.map((variant) => variant.id).join(" · ") : null;
}
