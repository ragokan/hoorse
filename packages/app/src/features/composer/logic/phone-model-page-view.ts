import {
  createModelPickerState,
  projectModelPicker,
  providerRailKey,
  type ModelPickerInput,
  type PickerAgent,
  type PickerItem,
  type PickerModel,
  type PickerPane,
} from "./model-picker-view";

/**
 * The phone Model page: one section per provider, stacked as an accordion, the selected model's
 * provider open first. At most one section is open, and tapping the open one collapses it.
 * A query replaces the accordion with ranked results from every provider and the configured
 * Agents, folded models included. It projects through the wide picker, so both order, fold, rank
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

export type PhoneSectionBody<
  Model extends PickerModel = PickerModel,
  Agent extends PickerAgent = PickerAgent,
> = Extract<PickerPane<Model, Agent>, { kind: "provider" }>;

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
      body: PhoneSectionBody<Model, Agent> | null;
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
  return { query: "", expandedKey: createModelPickerState(input).railKey, foldOverrides: {} };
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
  const picker = projectModelPicker(input, {
    query: state.query,
    railKey: state.expandedKey ?? "",
    focus: "list",
    activeKey: null,
    foldOverrides: state.foldOverrides,
  });
  const { pane } = picker;
  if (pane.kind === "noMatches") return { kind: "noMatches", query: pane.query };
  if (pane.kind === "search")
    return { kind: "search", agents: pane.agents, models: pane.models, items: pane.items };
  if (pane.kind === "empty") return { kind: "empty" };
  const sections: PhoneSection[] = [];
  if (picker.layout === "twoPane") {
    for (const item of picker.rail) sections.push(providerSection(input, item.providerID, item.count));
  } else {
    const provider = input.providers[0];
    if (provider) sections.push(providerSection(input, provider.id, provider.models.length));
  }
  const showSectionHeaders = sections.length > 1 || picker.layout === "twoPane";
  const expandedKey = showSectionHeaders && state.expandedKey === null ? null : picker.railKey;
  for (const section of sections) section.expanded = section.key === expandedKey;
  return {
    kind: "browse",
    sections,
    showSectionHeaders,
    body: expandedKey === null ? null : pane,
  };
}

function providerSection(input: ModelPickerInput, providerID: string, shown: number): PhoneSection {
  const provider = input.providers.find((entry) => entry.id === providerID);
  return {
    kind: "provider",
    key: providerRailKey(providerID),
    providerID,
    label: provider?.label ?? providerID,
    shown,
    total: provider?.models.length ?? 0,
    expanded: false,
  };
}

