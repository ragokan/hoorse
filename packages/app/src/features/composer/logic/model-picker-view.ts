// The model picker's projection and keys. No Agents entry in the rail and no Create Agent row (the owner's
// request, docs/contracts.md). Configured Agents stay reachable through search.
import { compareMatchScores, type MatchScore, scoreTextFields } from "@hoorse/protocol/search/text-match";
import { partitionProviderModels, type FoldKind, type ProviderPartition } from "./model-folding";

/**
 * The model picker: a rail of providers beside the open provider's list, or one list when there is
 * a single provider. It opens on the selected model's provider. A query replaces both with ranked
 * results from every provider, folded models included, and from the configured Agents. Phones stack
 * the same providers as an accordion.
 *
 * Everything the picker shows and every key it handles is derived here, so the views render the
 * projection and send the user's actions back through `reduceModelPicker`.
 */

/**
 * A provider's rail and section key. Provider IDs are any native string, so they carry a prefix.
 */
export function providerRailKey(providerID: string) {
  return `provider:${providerID}`;
}

/** About seven rows under the title and search, so a short list does not look cramped. */
const PICKER_MIN_HEIGHT = 360;
/** Below the rows: the rail's py-1 and room to spare, so its last row never touches the edge. */
const ROWS_SLACK = 16;
/** The rail's top padding (py-1), above its first row. */
const RAIL_TOP = 4;

/**
 * What sizes the picker, as drawn: its chrome (the title and the search) and a row's height (rail and list share
 * theirs), which follow the type scale and the platform's line; and the room on its side of the anchor, once measured.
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

export type ModelPickerLayout = "twoPane" | "singlePane";
type ModelPickerFocus = "rail" | "list";

export interface ModelPickerState {
  query: string;
  /** The open rail entry, a `providerRailKey`. */
  railKey: string;
  focus: ModelPickerFocus;
  /**
   * The row the keyboard moved to. `null` until an arrow key moves the cursor, so nothing is drawn
   * for a pointer user; Enter then acts on the selected model or the first row.
   */
  activeKey: string | null;
  /** Folds the user opened or closed, by provider. Others follow the partition's default. */
  foldOverrides: Readonly<Record<string, boolean>>;
}

export type ModelPickerAction =
  | { kind: "query"; query: string }
  | { kind: "selectRail"; railKey: string }
  | { kind: "activate"; key: string | null }
  | { kind: "toggleFold"; providerID: string; expanded: boolean }
  | { kind: "clearCursor" };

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
  focus: ModelPickerFocus;
  pane: PickerPane<Model, Agent>;
  /** The list row the keyboard cursor is on, or `null` when none is drawn. */
  activeKey: string | null;
}

export type ModelPickerKeyResult =
  | { kind: "state"; state: ModelPickerState }
  | { kind: "selectModel"; key: string }
  | { kind: "selectAgent"; id: string }
  | null;

export interface ModelPickerKeyEvent {
  key: string;
  shiftKey?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

export function agentItemKey(id: string) {
  return `agent:${id}`;
}

function foldItemKey(providerID: string) {
  return `fold:${providerID}`;
}

/** Two panes whenever the rail has a choice to make: several providers. */
export function resolveModelPickerLayout(input: ModelPickerInput): ModelPickerLayout {
  return input.providers.length > 1 ? "twoPane" : "singlePane";
}

/**
 * The popover keeps one height while it is open, so switching providers, opening a fold or
 * searching never moves it. It sizes to its longer list, folded rows included: a single pane to its
 * provider's rows, two panes to the rail's providers or the largest provider's rows, so the rail's
 * choice never moves it either. Floored at 360; capped to its room, where it is cut half a row into
 * the rail, so the scroll shows a part row, never a whole one at its edge.
 */
export function resolveModelPickerHeight(input: ModelPickerInput, metrics: ModelPickerMetrics): number {
  const twoPane = resolveModelPickerLayout(input) === "twoPane";
  const providers = twoPane ? input.providers : input.providers.slice(0, 1);
  const listRows = providers.reduce((max, provider) => Math.max(max, countAllRows(input, provider)), 0);
  const rows = Math.max(listRows, twoPane ? input.providers.length : 0);
  const { chrome, row } = metrics;
  const height = Math.max(chrome + rows * row + ROWS_SLACK, PICKER_MIN_HEIGHT);
  const room = metrics.room;
  if (room === undefined || height <= room) return height;
  const whole = Math.max(1, Math.floor((room - chrome - RAIL_TOP - row / 2) / row));
  return Math.min(room, chrome + RAIL_TOP + whole * row + Math.round(row / 2));
}

export function createModelPickerState(input: ModelPickerInput): ModelPickerState {
  return {
    query: "",
    railKey: resolveInitialRailKey(input),
    focus: "list",
    activeKey: null,
    foldOverrides: {},
  };
}

export function reduceModelPicker(
  state: ModelPickerState,
  action: ModelPickerAction,
): ModelPickerState {
  switch (action.kind) {
    case "query":
      return { ...state, query: action.query, focus: "list", activeKey: null };
    case "selectRail":
      return { ...state, railKey: action.railKey, focus: "list", activeKey: null };
    case "activate":
      return { ...state, activeKey: action.key, focus: "list" };
    case "toggleFold":
      return {
        ...state,
        foldOverrides: { ...state.foldOverrides, [action.providerID]: action.expanded },
      };
    case "clearCursor":
      return state.activeKey === null && state.focus === "list"
        ? state
        : { ...state, focus: "list", activeKey: null };
  }
}

interface ProjectionBase<Model extends PickerModel, Agent extends PickerAgent> {
  layout: ModelPickerLayout;
  rail: PickerRailItem[];
  railKey: string;
  pane: PickerPane<Model, Agent>;
  itemKeys: ReadonlySet<string>;
}
const projectionCache = new WeakMap<
  object,
  { key: string; base: ProjectionBase<PickerModel, PickerAgent> }
>();

export function projectModelPicker<Model extends PickerModel, Agent extends PickerAgent>(
  input: ModelPickerInput<Model, Agent>,
  state: ModelPickerState,
): ModelPickerProjection<Model, Agent> {
  const key = `${state.query}\u0000${state.railKey}\u0000${JSON.stringify(state.foldOverrides)}`;
  const cached = projectionCache.get(input);
  let base: ProjectionBase<Model, Agent>;
  if (cached?.key === key) {
    base = cached.base as ProjectionBase<Model, Agent>;
  } else {
    const layout = resolveModelPickerLayout(input);
    const rail = layout === "twoPane" ? buildRail(input) : [];
    const railKey = resolveRailKey(input, state, layout, rail);
    const query = normalizeQuery(state.query);
    const pane = query
      ? buildSearchPane(input, query, state.query.trim())
      : buildBrowsePane(input, state, railKey);
    base = { layout, rail, railKey, pane, itemKeys: new Set(pane.items.map((item) => item.key)) };
    projectionCache.set(input, { key, base: base as ProjectionBase<PickerModel, PickerAgent> });
  }
  const focus: ModelPickerFocus =
    base.layout === "twoPane" && !normalizeQuery(state.query) && state.focus === "rail" ? "rail" : "list";
  const activeKey =
    focus === "list" && state.activeKey && base.itemKeys.has(state.activeKey) ? state.activeKey : null;
  return { layout: base.layout, rail: base.rail, railKey: base.railKey, focus, pane: base.pane, activeKey };
}

/**
 * The row a key acts on without a cursor: the selected model in its provider's list, else the
 * first row, or the last for ArrowUp.
 */
function resolveImplicitKey(
  pane: PickerPane<PickerModel, PickerAgent>,
  selectedKey: string | null,
  direction: "ArrowUp" | "ArrowDown" | "Enter" = "Enter",
): string | null {
  const { items } = pane;
  if (items.length === 0) return null;
  if (pane.kind === "provider" && selectedKey && items.some((item) => item.key === selectedKey))
    return selectedKey;
  return direction === "ArrowUp" ? items[items.length - 1]!.key : items[0]!.key;
}

/**
 * Resolves a keydown into the next state or a pick, or `null` when the key belongs to text
 * editing or the host (an unclaimed Escape closes the picker).
 */
export function resolveModelPickerKey<Model extends PickerModel, Agent extends PickerAgent>(
  input: ModelPickerInput<Model, Agent>,
  state: ModelPickerState,
  event: ModelPickerKeyEvent,
): ModelPickerKeyResult {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
  const projection = projectModelPicker(input, state);
  const browsingTwoPanes = projection.layout === "twoPane" && !normalizeQuery(state.query);

  switch (event.key) {
    case "Escape":
      return state.query.length > 0
        ? { kind: "state", state: reduceModelPicker(state, { kind: "query", query: "" }) }
        : null;
    case "ArrowDown":
    case "ArrowUp":
      return moveCursor(input, projection, state, event.key);
    case "Enter":
      if (projection.focus === "rail") return enterList(input, projection, state);
      return activateItem(projection, state, input.selectedKey);
    case "ArrowRight":
      return browsingTwoPanes && projection.focus === "rail"
        ? enterList(input, projection, state)
        : null;
    case "ArrowLeft":
      return browsingTwoPanes && projection.focus === "list"
        ? { kind: "state", state: { ...state, focus: "rail", activeKey: null } }
        : null;
    default:
      return null;
  }
}

/** The label the keyboard cursor announces. */
export function describeCursor(projection: ModelPickerProjection): string | undefined {
  if (projection.focus === "rail") {
    return projection.rail.find((entry) => entry.key === projection.railKey)?.label;
  }
  const item = projection.pane.items.find((entry) => entry.key === projection.activeKey);
  switch (item?.kind) {
    case "model":
      return `${item.model.label}, ${item.model.providerLabel}`;
    case "agent":
      return item.agent.name;
    case "fold":
      return `${foldLabel(item.count)}, ${item.expanded ? "expanded" : "collapsed"}`;
    default:
      return undefined;
  }
}

export function foldLabel(count: number) {
  return `Older models (${count})`;
}

function moveCursor(
  input: ModelPickerInput,
  projection: ModelPickerProjection,
  state: ModelPickerState,
  key: "ArrowDown" | "ArrowUp",
): ModelPickerKeyResult {
  if (projection.focus === "rail") {
    const next = stepKey(
      projection.rail.map((item) => item.key),
      projection.railKey,
      key,
    );
    return next
      ? {
          kind: "state",
          state: {
            ...reduceModelPicker(state, { kind: "selectRail", railKey: next }),
            focus: "rail",
          },
        }
      : null;
  }
  const next =
    projection.activeKey === null
      ? resolveImplicitKey(projection.pane, input.selectedKey, key)
      : stepKey(
          projection.pane.items.map((item) => item.key),
          projection.activeKey,
          key,
        );
  return next
    ? { kind: "state", state: reduceModelPicker(state, { kind: "activate", key: next }) }
    : null;
}

function enterList(
  input: ModelPickerInput,
  projection: ModelPickerProjection,
  state: ModelPickerState,
): ModelPickerKeyResult {
  const key = resolveImplicitKey(projection.pane, input.selectedKey, "ArrowDown");
  if (key === null) return null;
  return { kind: "state", state: reduceModelPicker(state, { kind: "activate", key }) };
}

function activateItem(
  projection: ModelPickerProjection,
  state: ModelPickerState,
  selectedKey: string | null,
): ModelPickerKeyResult {
  const key = projection.activeKey ?? resolveImplicitKey(projection.pane, selectedKey);
  const item = projection.pane.items.find((entry) => entry.key === key);
  switch (item?.kind) {
    case "model":
      return { kind: "selectModel", key: item.model.key };
    case "agent":
      return { kind: "selectAgent", id: item.agent.id };
    case "fold":
      return {
        kind: "state",
        state: reduceModelPicker(
          { ...state, activeKey: item.key, focus: "list" },
          { kind: "toggleFold", providerID: item.providerID, expanded: !item.expanded },
        ),
      };
    default:
      return null;
  }
}

function stepKey(
  keys: readonly string[],
  current: string | null,
  key: "ArrowDown" | "ArrowUp",
): string | null {
  if (keys.length === 0) return null;
  const index = current === null ? -1 : keys.indexOf(current);
  if (index < 0) return key === "ArrowDown" ? keys[0]! : keys[keys.length - 1]!;
  return keys[(index + (key === "ArrowDown" ? 1 : keys.length - 1)) % keys.length]!;
}

/** The selected model's provider, else the first provider. */
function resolveInitialRailKey(input: ModelPickerInput): string {
  const selected = input.providers.find(
    (provider) =>
      provider.id === input.selectedProvider ||
      provider.models.some((model) => model.key === input.selectedKey),
  );
  return providerRailKey((selected ?? input.providers[0])?.id ?? "");
}

function resolveRailKey(
  input: ModelPickerInput,
  state: ModelPickerState,
  layout: ModelPickerLayout,
  rail: readonly PickerRailItem[],
): string {
  if (layout === "singlePane") return resolveInitialRailKey(input);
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
  state: ModelPickerState,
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
    items: buildProviderItems<Model, Agent>(provider.id, partition, state),
  };
}

function buildProviderItems<Model extends PickerModel, Agent extends PickerAgent>(
  providerID: string,
  partition: ProviderPartition<Model>,
  state: ModelPickerState,
): PickerItem<Model, Agent>[] {
  const primary = partition.primary.map((model) => toModelItem<Model, Agent>(model, null));
  if (partition.foldKind === null) return primary;
  const expanded = state.foldOverrides[providerID] ?? partition.defaultExpanded;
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

function countAllRows(input: ModelPickerInput, provider: PickerProvider): number {
  const partition = partitionFor(input, provider);
  return provider.models.length + (partition.foldKind === null ? 0 : 1);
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
