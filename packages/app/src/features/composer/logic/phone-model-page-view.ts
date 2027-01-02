import {
  buildProviderItems,
  buildSearchPane,
  normalizeQuery,
  partitionFor,
  providerRailKey,
  resolveInitialRailKey,
  type ModelPickerInput,
  type PickerAgent,
  type PickerItem,
  type PickerModel,
} from "./model-picker-view";

/**
 * The phone Model page: one section per provider, stacked as an accordion, the selected model's
 * provider open first. At most one section is open, and tapping the open one collapses it.
 * A query replaces the accordion with ranked results from every provider and the configured
 * Agents, folded models included. Its rows and search are the Mac list's, so both order, fold, rank
 * and search the same way.
 */

export interface PhoneModelPageState {
  query: string;
  /** The open section (a `providerRailKey`), or `null` when all are closed. */
  expandedKey: string | null;
  /** Folds the user opened or closed, by provider. Others follow the partition's default. */
  foldOverrides: Readonly<Record<string, boolean>>;
}

export type PhoneModelPageAction =
  | { kind: "query"; query: string }
  | { kind: "toggleSection"; key: string }
  | { kind: "toggleFold"; providerID: string; expanded: boolean };

export type PhoneSection = {
  kind: "provider";
  key: string;
  providerID: string;
  label: string;
  /** Models listed before the fold. */
  shown: number;
  total: number;
  expanded: boolean;
};

export type PhoneModelPageProjection<
  Model extends PickerModel = PickerModel,
  Agent extends PickerAgent = PickerAgent,
> =
  | {
      kind: "browse";
      sections: PhoneSection[];
      /** False for a lone provider without Agents: its models are the page, with no header. */
      showSectionHeaders: boolean;
      /** What the open section lists, or `null` when every section is closed. */
      body: PickerItem<Model, Agent>[] | null;
    }
  | {
      kind: "search";
      agents: PickerItem<Model, Agent>[];
      models: PickerItem<Model, Agent>[];
      items: PickerItem<Model, Agent>[];
    }
  | { kind: "noMatches"; query: string }
  /** Nothing to list: no models. */
  | { kind: "empty" };

export function createPhoneModelPageState(input: ModelPickerInput): PhoneModelPageState {
  return { query: "", expandedKey: resolveInitialRailKey(input), foldOverrides: {} };
}

export function reducePhoneModelPage(
  state: PhoneModelPageState,
  action: PhoneModelPageAction,
): PhoneModelPageState {
  switch (action.kind) {
    case "query":
      return { ...state, query: action.query };
    case "toggleSection":
      return { ...state, expandedKey: state.expandedKey === action.key ? null : action.key };
    case "toggleFold":
      return {
        ...state,
        foldOverrides: { ...state.foldOverrides, [action.providerID]: action.expanded },
      };
  }
}

export function projectPhoneModelPage<Model extends PickerModel, Agent extends PickerAgent>(
  input: ModelPickerInput<Model, Agent>,
  state: PhoneModelPageState,
): PhoneModelPageProjection<Model, Agent> {
  const query = normalizeQuery(state.query);
  if (query) return buildSearchPane(input, query, state.query.trim());
  const { providers } = input;
  if (!providers.length) return { kind: "empty" };
  // A lone provider has no header: it is always open and counts all its models.
  const stacked = providers.length > 1;
  // A key no provider has opens the first one; `null` closes all.
  const open =
    stacked && state.expandedKey === null
      ? undefined
      : (providers.find((provider) => providerRailKey(provider.id) === state.expandedKey) ?? providers[0]);
  return {
    kind: "browse",
    sections: providers.map((provider) => ({
      kind: "provider",
      key: providerRailKey(provider.id),
      providerID: provider.id,
      label: provider.label,
      shown: stacked ? partitionFor(input, provider).primary.length : provider.models.length,
      total: provider.models.length,
      expanded: provider === open,
    })),
    showSectionHeaders: stacked,
    body: open ? buildProviderItems(open.id, partitionFor(input, open), state.foldOverrides) : null,
  };
}
