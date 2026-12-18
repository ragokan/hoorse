// The model picker's projection. No Agents entry in the rail and no Create Agent row (the owner's
// request, docs/contracts.md). Configured Agents stay reachable through search.
import { compareMatchScores, type MatchScore, scoreTextFields } from "@hoorse/protocol/search/text-match";
import { partitionProviderModels, type FoldKind, type ProviderPartition } from "./model-folding";

/**
 * The model picker: one list with a heading per provider, opened on the selected model. A query
 * replaces it with ranked results from every provider, folded models included, and from the
 * configured Agents. Phones stack the same providers as an accordion (phone-model-page-view.ts),
 * one open provider at a time through `projectModelPicker`.
 *
 * What the picker shows is derived here; NSH's Command owns the highlight, the keys and what a
 * screen reader hears.
 */

/**
 * A provider's section key. Provider IDs are any native string, so they carry a prefix.
 */
export function providerRailKey(providerID: string) {
  return `provider:${providerID}`;
}

/** About seven rows under the title and search, so a short list does not look cramped. */
const PICKER_MIN_HEIGHT = 360;
/** Below the rows: room to spare, so the last row never touches the edge. */
const ROWS_SLACK = 16;

/**
 * What sizes the picker, as drawn: its chrome (the title and the search) and a row's height, which follow the type
 * scale and the platform's line; and the room on its side of the anchor, once measured.
 */
export interface ModelPickerMetrics {
  chrome: number;
  row: number;
  room?: number;
}

export interface PickerModel {
  /** `provider/model`, unique across providers. */
  key: string;
  providerID: string;
  modelId: string;
  label: string;
  providerLabel: string;
  /** The native model family, such as `claude-opus`. Older releases of a family fold. */
  family?: string;
  /** Native release time in milliseconds. */
  released?: number;
}

export interface PickerProvider<Model extends PickerModel = PickerModel> {
  id: string;
  label: string;
  /** In display order. */
  models: readonly Model[];
}

export interface PickerAgent {
  id: string;
  name: string;
}

export interface ModelPickerInput<
  Model extends PickerModel = PickerModel,
  Agent extends PickerAgent = PickerAgent,
> {
  providers: readonly PickerProvider<Model>[];
  /** The configured Agents the search lists. Empty when the surface offers none. */
  agents: readonly Agent[];
  /** The selected model's key, or `null`. */
  selectedKey: string | null;
  /** The selected model's provider, which the picker opens on even if the model is gone. */
  selectedProvider?: string | null;
  /** The host's default model, which never folds. */
  defaultKey?: string | null;
}

export type ModelPickerLayout = "sections" | "single";

/** What a projection is of: the query, the open provider (the phone's section) and the folds the user opened or closed. */
export interface ModelPickerView {
  query: string;
  /** The open provider, a `providerRailKey`. */
  railKey: string;
  /** Folds the user opened or closed, by provider. Others follow the partition's default. */
  foldOverrides: Readonly<Record<string, boolean>>;
}

type PickerRailItem = { kind: "provider"; key: string; providerID: string; label: string; count: number };

export type PickerItem<
  Model extends PickerModel = PickerModel,
  Agent extends PickerAgent = PickerAgent,
> =
  | {
      kind: "model";
      key: string;
      model: Model;
      /** Search only: the fold this model sits behind while browsing. */
      tag: FoldKind;
    }
  | {
      kind: "fold";
      key: string;
      providerID: string;
      foldKind: NonNullable<FoldKind>;
      count: number;
      expanded: boolean;
    }
  | { kind: "agent"; key: string; agent: Agent };

export type PickerPane<
  Model extends PickerModel = PickerModel,
  Agent extends PickerAgent = PickerAgent,
> =
  | {
      kind: "provider";
      providerID: string;
      label: string;
      shown: number;
      total: number;
      foldKind: FoldKind;
      items: PickerItem<Model, Agent>[];
    }
  | {
      kind: "search";
      agents: PickerItem<Model, Agent>[];
      models: PickerItem<Model, Agent>[];
      items: PickerItem<Model, Agent>[];
    }
  | { kind: "noMatches"; query: string; items: [] }
  | { kind: "empty"; items: [] };

export interface ModelPickerProjection<
  Model extends PickerModel = PickerModel,
  Agent extends PickerAgent = PickerAgent,
> {
  layout: ModelPickerLayout;
  rail: PickerRailItem[];
  railKey: string;
  pane: PickerPane<Model, Agent>;
}

export function agentItemKey(id: string) {
  return `agent:${id}`;
}

function foldItemKey(providerID: string) {
  return `fold:${providerID}`;
}

/** Several providers: the phone stacks them as sections. */
export function resolveModelPickerLayout(input: ModelPickerInput): ModelPickerLayout {
  return input.providers.length > 1 ? "sections" : "single";
}

/**
 * The popover keeps one height while it is open, so opening a fold or searching never moves it. It sizes to its list
 * as it opens: a heading, the shown rows and the fold row of every provider. Floored at 360; capped to its room, where
 * it is cut half a row into the last row, so the scroll shows a part row, never a whole one at its edge.
 */
export function resolveModelPickerHeight(input: ModelPickerInput, metrics: ModelPickerMetrics): number {
  const rows = input.providers.reduce((sum, provider) => sum + countRows(input, provider), 0);
  const { chrome, row } = metrics;
  const height = Math.max(chrome + rows * row + ROWS_SLACK, PICKER_MIN_HEIGHT);
  const room = metrics.room;
  if (room === undefined || height <= room) return height;
  const whole = Math.max(1, Math.floor((room - chrome - row / 2) / row));
  return Math.min(room, chrome + whole * row + Math.round(row / 2));
}

interface ProjectionBase<Model extends PickerModel, Agent extends PickerAgent> {
  layout: ModelPickerLayout;
  rail: PickerRailItem[];
  railKey: string;
  pane: PickerPane<Model, Agent>;
}
const projectionCache = new WeakMap<
  object,
  { key: string; base: ProjectionBase<PickerModel, PickerAgent> }
>();

export function projectModelPicker<Model extends PickerModel, Agent extends PickerAgent>(
  input: ModelPickerInput<Model, Agent>,
  state: ModelPickerView,
): ModelPickerProjection<Model, Agent> {
  const key = `${state.query}\u0000${state.railKey}\u0000${JSON.stringify(state.foldOverrides)}`;
  const cached = projectionCache.get(input);
  let base: ProjectionBase<Model, Agent>;
  if (cached?.key === key) {
    base = cached.base as ProjectionBase<Model, Agent>;
  } else {
    const layout = resolveModelPickerLayout(input);
    const rail = layout === "sections" ? buildRail(input) : [];
    const railKey = resolveRailKey(input, state, layout, rail);
    const query = normalizeQuery(state.query);
    const pane = query
      ? buildSearchPane(input, query, state.query.trim())
      : buildBrowsePane(input, state, railKey);
    base = { layout, rail, railKey, pane };
    projectionCache.set(input, { key, base: base as ProjectionBase<PickerModel, PickerAgent> });
  }
  return base;
}

/** The heading a row of the wide picker's list sits under: a provider (with the models it shows) or a search's group. */
export interface PickerGroup {
  label: string;
  providerID?: string;
  shown?: number;
}

export interface PickerRow<
  Model extends PickerModel = PickerModel,
  Agent extends PickerAgent = PickerAgent,
> {
  item: PickerItem<Model, Agent>;
  group: PickerGroup | null;
}

/**
 * The wide picker's one list: every provider's rows under its own heading, each provider's fold open or closed as the
 * user left it; a query replaces them with the ranked Agents and models, under headings only when Agents are listed.
 */
export function listRows<Model extends PickerModel, Agent extends PickerAgent>(
  input: ModelPickerInput<Model, Agent>,
  view: Pick<ModelPickerView, "query" | "foldOverrides">,
): PickerRow<Model, Agent>[] {
  if (!normalizeQuery(view.query)) {
    return input.providers.flatMap((provider) => {
      const partition = partitionFor(input, provider);
      const group = { label: provider.label, providerID: provider.id, shown: partition.primary.length };
      return buildProviderItems<Model, Agent>(provider.id, partition, view.foldOverrides).map((item) => ({ item, group }));
    });
  }
  const { pane } = projectModelPicker(input, { ...view, railKey: "" });
  if (pane.kind !== "search") return [];
  const agents = { label: "Agents" };
  const models = pane.agents.length ? { label: "Models" } : null;
  return [...pane.agents.map((item) => ({ item, group: agents })), ...pane.models.map((item) => ({ item, group: models }))];
}

export function foldLabel(count: number) {
  return `Older models (${count})`;
}

/** The selected model's provider, else the first provider. */
export function resolveInitialRailKey(input: ModelPickerInput): string {
  const selected = input.providers.find(
    (provider) =>
      provider.id === input.selectedProvider ||
      provider.models.some((model) => model.key === input.selectedKey),
  );
  return providerRailKey((selected ?? input.providers[0])?.id ?? "");
}

function resolveRailKey(
  input: ModelPickerInput,
  state: ModelPickerView,
  layout: ModelPickerLayout,
  rail: readonly PickerRailItem[],
): string {
  if (layout === "single") return resolveInitialRailKey(input);
  if (rail.some((item) => item.key === state.railKey)) return state.railKey;
  return rail[0]?.key ?? "";
}

function buildRail(input: ModelPickerInput): PickerRailItem[] {
  return input.providers.map((provider) => ({
    kind: "provider",
    key: providerRailKey(provider.id),
    providerID: provider.id,
    label: provider.label,
    count: partitionFor(input, provider).primary.length,
  }));
}

function buildBrowsePane<Model extends PickerModel, Agent extends PickerAgent>(
  input: ModelPickerInput<Model, Agent>,
  state: ModelPickerView,
  railKey: string,
): PickerPane<Model, Agent> {
  const provider = input.providers.find((entry) => providerRailKey(entry.id) === railKey);
  if (!provider) return { kind: "empty", items: [] };
  const partition = partitionFor(input, provider);
  return {
    kind: "provider",
    providerID: provider.id,
    label: provider.label,
    shown: partition.primary.length,
    total: provider.models.length,
    foldKind: partition.foldKind,
    items: buildProviderItems<Model, Agent>(provider.id, partition, state.foldOverrides),
  };
}

function buildProviderItems<Model extends PickerModel, Agent extends PickerAgent>(
  providerID: string,
  partition: ProviderPartition<Model>,
  foldOverrides: Readonly<Record<string, boolean>>,
): PickerItem<Model, Agent>[] {
  const primary = partition.primary.map((model) => toModelItem<Model, Agent>(model, null));
  if (partition.foldKind === null) return primary;
  const expanded = foldOverrides[providerID] ?? partition.defaultExpanded;
  const fold: PickerItem<Model, Agent> = {
    kind: "fold",
    key: foldItemKey(providerID),
    providerID,
    foldKind: partition.foldKind,
    count: partition.folded.length,
    expanded,
  };
  const folded = expanded
    ? partition.folded.map((model) => toModelItem<Model, Agent>(model, null))
    : [];
  return [...primary, fold, ...folded];
}

function buildSearchPane<Model extends PickerModel, Agent extends PickerAgent>(
  input: ModelPickerInput<Model, Agent>,
  query: string,
  displayQuery: string,
): PickerPane<Model, Agent> {
  const agents = rankAgents(input.agents, query).map((agent): PickerItem<Model, Agent> => ({
    kind: "agent",
    key: agentItemKey(agent.id),
    agent,
  }));
  const candidates: { model: Model; tag: FoldKind }[] = [];
  for (const provider of input.providers) {
    const partition = partitionFor(input, provider);
    for (const model of partition.primary) candidates.push({ model, tag: null });
    for (const model of partition.folded) candidates.push({ model, tag: partition.foldKind });
  }
  const models = rankModels(candidates, query).map(({ model, tag }) =>
    toModelItem<Model, Agent>(model, tag),
  );
  if (agents.length === 0 && models.length === 0)
    return { kind: "noMatches", query: displayQuery, items: [] };
  return { kind: "search", agents, models, items: [...agents, ...models] };
}

function rankAgents<Agent extends PickerAgent>(agents: readonly Agent[], query: string) {
  const scored: { agent: Agent; score: MatchScore }[] = [];
  for (const agent of agents) {
    const score = scoreTextFields(query, [agent.name, agent.id]);
    if (score) scored.push({ agent, score });
  }
  return scored.sort((a, b) => compareMatchScores(a.score, b.score)).map((entry) => entry.agent);
}

// The closer match wins wherever the model sits, so "opus 4.6" finds a folded Opus 4.6 before a
// shown model that only scatters "opus" across its ID. Equal matches put shown models first; the
// sort is stable, so the rest keep provider and model order.
function rankModels<Model extends PickerModel>(
  candidates: { model: Model; tag: FoldKind }[],
  query: string,
) {
  const scored: { model: Model; tag: FoldKind; score: MatchScore }[] = [];
  for (const candidate of candidates) {
    const { model } = candidate;
    const score = scoreTextFields(query, [model.label, model.modelId, model.providerLabel]);
    if (score) scored.push({ ...candidate, score });
  }
  return scored.sort(
    (a, b) =>
      compareMatchScores(a.score, b.score) || Number(a.tag !== null) - Number(b.tag !== null),
  );
}

// A provider's models and the selection never change while the picker is open: partition once, not per projection.
const partitions = new WeakMap<object, Map<string, ProviderPartition<PickerModel>>>();
function partitionFor<Model extends PickerModel>(
  input: ModelPickerInput<Model, PickerAgent>,
  provider: PickerProvider<Model>,
): ProviderPartition<Model> {
  const key = `${input.selectedKey ?? ""}\u0000${input.defaultKey ?? ""}`;
  let byKey = partitions.get(provider);
  if (!byKey) {
    byKey = new Map();
    partitions.set(provider, byKey);
  }
  let partition = byKey.get(key) as ProviderPartition<Model> | undefined;
  if (!partition) {
    partition = partitionProviderModels(provider.models, {
      selectedKey: input.selectedKey,
      defaultKey: input.defaultKey ?? null,
    });
    byKey.set(key, partition as ProviderPartition<PickerModel>);
  }
  return partition;
}

/** A provider's heading, its shown rows and its fold row. */
function countRows(input: ModelPickerInput, provider: PickerProvider): number {
  const partition = partitionFor(input, provider);
  return 1 + partition.primary.length + (partition.foldKind === null ? 0 : 1);
}

function toModelItem<Model extends PickerModel, Agent extends PickerAgent>(
  model: Model,
  tag: FoldKind,
): PickerItem<Model, Agent> {
  return { kind: "model", key: model.key, model, tag };
}

function normalizeQuery(value: string): string {
  return value.trim().toLowerCase();
}
