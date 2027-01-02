// The model picker's projection. No Agents entry in the rail and no Create Agent row (the owner's
// request, docs/contracts.md). Configured Agents stay reachable through search.
import { compareMatchScores, type MatchScore, scoreTextFields } from "@hoorse/protocol/search/text-match";
import { partitionProviderModels, type FoldKind, type ProviderPartition } from "./model-folding";

/**
 * The model picker: one list with a heading per provider, opened on the selected model. A query
 * replaces it with ranked results from every provider, folded models included, and from the
 * configured Agents. Phones stack the same providers as an accordion (phone-model-page-view.ts),
 * one open provider at a time, from the same rows and search.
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

/** What the list is of: the query and the folds the user opened or closed. */
export interface ModelPickerView {
  query: string;
  /** Folds the user opened or closed, by provider. Others follow the partition's default. */
  foldOverrides: Readonly<Record<string, boolean>>;
}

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

/** What a query lists. */
export type PickerPane<
  Model extends PickerModel = PickerModel,
  Agent extends PickerAgent = PickerAgent,
> =
  | {
      kind: "search";
      agents: PickerItem<Model, Agent>[];
      models: PickerItem<Model, Agent>[];
      items: PickerItem<Model, Agent>[];
    }
  | { kind: "noMatches"; query: string; items: [] };

export function agentItemKey(id: string) {
  return `agent:${id}`;
}

function foldItemKey(providerID: string) {
  return `fold:${providerID}`;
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

/** The heading a row of the wide picker's list sits under: a provider or a search's group. */
export interface PickerGroup {
  label: string;
  providerID?: string;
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
  view: ModelPickerView,
): PickerRow<Model, Agent>[] {
  const query = normalizeQuery(view.query);
  if (!query) {
    return input.providers.flatMap((provider) => {
      const partition = partitionFor(input, provider);
      const group = { label: provider.label, providerID: provider.id };
      return buildProviderItems<Model, Agent>(provider.id, partition, view.foldOverrides).map((item) => ({ item, group }));
    });
  }
  const pane = buildSearchPane(input, query, view.query.trim());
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

/** A provider's shown rows, its fold row and, when open, the folded models. */
export function buildProviderItems<Model extends PickerModel, Agent extends PickerAgent>(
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

export function buildSearchPane<Model extends PickerModel, Agent extends PickerAgent>(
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
export function partitionFor<Model extends PickerModel>(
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

export function normalizeQuery(value: string): string {
  return value.trim().toLowerCase();
}
