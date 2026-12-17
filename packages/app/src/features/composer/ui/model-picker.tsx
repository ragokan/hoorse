// The model picker's body: header, rail, list pane, fold rows, the keyboard cursor and its
// announcement, PaneHeading; the rows, the "Older" tag, headings and empty states; pointer sizing.
// The projection and keys are logic/model-picker-view.ts. By the owner's request
// (docs/contracts.md): no Agents entry in the rail, no Agents pane and no Create Agent row; the
// configured Agents are found through search. There is no Agent editor modal (Edit Agents, a row's
// edit action; see README).
import { announce, computed, effect, type JSX, keymap, List, type ListRef, Scroll, signal, untracked, View, type ViewRef } from "nsh";
import type { Agent, CatalogModel, ModelRef, Provider } from "../../../core";
import { compareModelOrder, modelKey, selectableModels } from "../../../core";
import { isModeAgent } from "../../../core/ext";
import { Button, cx, Icon, SearchInput, Spinner, UiText } from "../../../ui";
import { effortLabel, modelProviderBrand, permissionMode, resolveEffort, resolvePermissions } from "../logic/agent-controls";
import {
  createModelPickerState,
  describeCursor,
  foldLabel,
  type ModelPickerInput,
  type ModelPickerState,
  type PickerAgent,
  type PickerItem,
  type PickerModel,
  type PickerPane,
  projectModelPicker,
  reduceModelPicker,
  resolveModelPickerHeight,
  resolveModelPickerKey,
  resolveModelPickerLayout,
} from "../logic/model-picker-view";
import { baseModel } from "../logic/model-speed";

const TWO_PANE_WIDTH = 560;
const SINGLE_PANE_WIDTH = 360;
/** The rail's minimum width; a picker starts here until it measures its own longest provider name. */
export const MODEL_PICKER_RAIL_WIDTH = 192;
const KEY_OPTIONS = { when: "always", overFocused: true } as const;

interface ComposerPickerModel extends PickerModel {
  model: CatalogModel;
}
interface ComposerPickerAgent extends PickerAgent {
  agent: Agent;
  summary: string;
}
export type ComposerPickerInput = ModelPickerInput<ComposerPickerModel, ComposerPickerAgent>;
export type ComposerPickerItem = PickerItem<ComposerPickerModel, ComposerPickerAgent>;
type ComposerPickerPane = PickerPane<ComposerPickerModel, ComposerPickerAgent>;

export interface PickerCatalog {
  agents: readonly Agent[];
  models: readonly CatalogModel[];
  providers: readonly Provider[];
  /** The selection (a speed tier lists under its standard model). */
  selected: ModelRef | null;
  /** The host's default model, which never folds. */
  defaultModel: ModelRef | null;
}

/** agentSummary: provider · model · mode · thinking, from the Agent's model or the default. */
function agentSummary(agent: Agent, catalog: PickerCatalog) {
  const selected = agent.model ?? catalog.defaultModel ?? catalog.selected;
  const model = selected ? catalog.models.find((item) => modelKey(item) === modelKey(selected)) : undefined;
  const provider = catalog.providers.find((item) => item.id === selected?.providerID);
  const effort = resolveEffort(model, selected?.variant);
  return [provider?.name ?? selected?.providerID, model?.name ?? selected?.id, permissionMode(resolvePermissions(agent.permissions)).label, effort ? effortLabel(effort) : undefined]
    .filter(Boolean)
    .join(" · ");
}

/**
 * buildComposerPickerInput: the catalog by provider in the picker's one order, speed tiers folded
 * into their standard model; build and plan are modes, not Agents.
 */
export function buildPickerInput(catalog: PickerCatalog): ComposerPickerInput {
  const names = new Map(catalog.providers.map((provider) => [provider.id, provider.name]));
  const rows: ComposerPickerModel[] = selectableModels(catalog.models).map((model) => ({
    key: modelKey(model),
    providerID: model.providerID,
    modelId: model.id,
    label: model.name,
    providerLabel: names.get(model.providerID) ?? model.providerID,
    family: model.family,
    // Native config models without a release date report 0.
    released: model.time?.released || undefined,
    model,
  }));
  rows.sort((a, b) => compareModelOrder({ provider: a.providerLabel, name: a.label }, { provider: b.providerLabel, name: b.label }));
  const groups = new Map<string, { id: string; label: string; models: ComposerPickerModel[] }>();
  for (const row of rows) {
    let group = groups.get(row.providerID);
    if (!group) {
      group = { id: row.providerID, label: row.providerLabel, models: [] };
      groups.set(row.providerID, group);
    }
    group.models.push(row);
  }
  const listed = catalog.agents
    .filter((agent) => !isModeAgent(agent))
    .map((agent) => ({ id: agent.id, name: agent.name, agent, summary: agentSummary(agent, catalog) }));
  const selected = baseModel(catalog.models, catalog.selected);
  const hostDefault = baseModel(catalog.models, catalog.defaultModel);
  return {
    providers: [...groups.values()],
    agents: listed,
    selectedKey: selected ? modelKey(selected) : null,
    selectedProvider: catalog.selected?.providerID ?? null,
    defaultKey: hostDefault ? modelKey(hostDefault) : null,
  };
}

/**
 * The picker's chrome (the title and the search) and a row's height as last drawn (ModelPickerBody measures them):
 * they follow the type scale and the platform's line. Until the first draw, the Mac's at its default size. The rail's
 * width is the picker's own (modelPickerSize's `rail`), since each picker's providers differ.
 */
const drawn = signal({ chrome: 80, row: 36 });
const setDrawn = (next: { chrome?: number; row?: number }) => {
  const current = untracked(drawn);
  const measured = {
    chrome: Math.round(next.chrome ?? current.chrome),
    row: Math.round(next.row ?? current.row),
  };
  if (measured.chrome > 0 && measured.row > 0 && (measured.chrome !== current.chrome || measured.row !== current.row)) {
    drawn.set(measured);
  }
};

/** The popover's one size while it is open (resolveModelPickerLayout / resolveModelPickerHeight), within `room` once measured. */
export function modelPickerSize(input: ComposerPickerInput, room?: number, rail = MODEL_PICKER_RAIL_WIDTH) {
  return {
    // Two panes: the rail as wide as its longest provider name (min-w-48 to max-w-64), then the list's 368.
    width: resolveModelPickerLayout(input) === "twoPane" ? TWO_PANE_WIDTH - MODEL_PICKER_RAIL_WIDTH + rail : SINGLE_PANE_WIDTH,
    height: resolveModelPickerHeight(input, { ...drawn(), room }),
  };
}

interface ListEntry {
  id: string;
  heading?: string;
  item?: ComposerPickerItem;
}

/** Search results carry headings between their groups; every other pane is a flat list. */
export function listEntries(pane: ComposerPickerPane): ListEntry[] {
  const toEntry = (item: ComposerPickerItem): ListEntry => ({ id: item.key, item });
  if (pane.kind !== "search" || pane.agents.length === 0) return pane.items.map(toEntry);
  return [
    { id: "heading:agents", heading: "Agents" },
    ...pane.agents.map(toEntry),
    ...(pane.models.length ? [{ id: "heading:models", heading: "Models" }] : []),
    ...pane.models.map(toEntry),
  ];
}

/** Mounted only while the popover is open, so every opening starts from the current selection. */
export function ModelPickerBody(props: {
  input: ComposerPickerInput;
  loading: boolean;
  error: string | null;
  onRetry?: () => Promise<void> | undefined;
  onSelectModel: (model: CatalogModel) => void;
  onSelectAgent: (id: string) => void;
  /** The rail's width as drawn, for the owner's modelPickerSize (each picker measures its own). */
  onRailWidth?: (width: number) => void;
  /** The search has text: the popover keeps Escape for clearing it instead of closing. */
  onSearchActive?: (active: boolean) => void;
  /** Hands the popover the Escape that clears the search. */
  bindSearchCancel?: (cancel: () => void) => void;
}) {
  const state = signal<ModelPickerState>(createModelPickerState(untracked(() => props.input)));
  // While an IME composes in the search, its keys belong to the candidate UI: no picker cursor
  // moves and Enter does not select (the message editor guards alike).
  const composing = signal(false);
  // A catalog that arrives after the popover opened still opens on the selected model's provider.
  let seeded = untracked(() => props.input.providers.length > 0);
  effect(() => {
    const input = props.input;
    if (seeded || input.providers.length === 0) return;
    seeded = true;
    state.set({ ...createModelPickerState(input), query: untracked(state).query });
  });
  const projection = computed(() => projectModelPicker(props.input, state()));
  // Cursor moves keep the same pane: the list does not rebuild its entries.
  const pane = computed(() => projection().pane);
  const entries = computed(() => listEntries(pane()));
  const hasEntries = computed(() => entries().length > 0);
  // The virtualized entry list (List). list() below is rebuilt on every projection change, so each cursor
  // move meets a fresh List at offset 0 and the cursor row is revealed from there, as the rows' old
  // reveal({ vertical: "nearest" }) did on the rebuilt Scroll: bottom-aligned, clamped at the top.
  let paneList: ListRef | undefined;
  let search: { focus(): void } | undefined;
  // A pointer choice inside the picker leaves typing in search.
  const focusSearch = () => search?.focus();

  function onKey(key: string) {
    const input = untracked(() => props.input);
    const result = resolveModelPickerKey(input, untracked(state), { key });
    if (!result) return;
    switch (result.kind) {
      case "state": {
        state.set(result.state);
        const next = projectModelPicker(input, result.state);
        const label = next.focus === "rail" || next.activeKey !== null ? describeCursor(next) : undefined;
        if (label) announce(label);
        break;
      }
      case "selectModel": {
        const model = input.providers.flatMap((provider) => provider.models).find((entry) => entry.key === result.key);
        if (model) props.onSelectModel(model.model);
        break;
      }
      case "selectAgent":
        props.onSelectAgent(result.id);
        break;
    }
  }
  const browsingTwoPanes = computed(() => projection().layout === "twoPane" && !state().query.trim());
  const hasQuery = computed(() => state().query.length > 0);
  // The search keeps the focus; the picker's keys are bound over it while it is open. Escape goes to
  // the popover first: while the search has text it stays open and clears it (onSearchCancel).
  effect(() => props.onSearchActive?.(hasQuery()));
  props.bindSearchCancel?.(() => onKey("Escape"));
  effect(() => {
    if (composing()) return;
    if (!hasEntries() && !browsingTwoPanes()) return;
    const offs = [
      keymap.bind({ up: () => onKey("ArrowUp"), down: () => onKey("ArrowDown") }, { ...KEY_OPTIONS, repeat: true }),
      keymap.bind("enter", () => onKey("Enter"), KEY_OPTIONS),
    ];
    if (browsingTwoPanes()) offs.push(keymap.bind({ left: () => onKey("ArrowLeft"), right: () => onKey("ArrowRight") }, KEY_OPTIONS));
    return () => offs.forEach((off) => off());
  });

  effect(() => {
    const key = projection().activeKey;
    const index = key ? entries().findIndex((entry) => entry.id === key) : -1;
    if (index < 0 || !paneList) return;
    paneList.scrollToIndex({ index, viewPosition: 1, animated: false });
  });
  const selectRail = (railKey: string) => {
    state.set(reduceModelPicker(untracked(state), { kind: "selectRail", railKey }));
    focusSearch();
  };
  const toggleFold = (item: Extract<ComposerPickerItem, { kind: "fold" }>) => {
    state.set(reduceModelPicker(untracked(state), { kind: "toggleFold", providerID: item.providerID, expanded: !item.expanded }));
    focusSearch();
  };

  const catalogUnavailable = () => props.input.providers.length === 0;
  const searching = () => pane().kind === "search" || pane().kind === "noMatches";
  const showRail = () => !searching() && projection().layout === "twoPane";

  const list = (): JSX.Element => {
    const current = pane();
    return (
      <View class="min-h-0 min-w-0 flex-1" role={showRail() ? "tabpanel" : undefined} testID="model-picker-list">
        <PaneHeading pane={current} hidden={showRail()} />
        <If when={catalogUnavailable()}>
          <PickerEmpty message="No models available on this host. Check Models and Accounts in Settings." />
        </If>
        <If when={current.kind === "noMatches"}>
          <PickerEmpty message={`No models match "${current.kind === "noMatches" ? current.query : ""}"`} search />
        </If>
        <If when={hasEntries()}>
          <List
            ref={(node) => {
              paneList = node;
            }}
            each={entries()}
            keyExtractor={(entry) => entry.id}
            estimatedItemSize={36}
            class="flex-1"
            contentStyle={{ paddingBottom: 32 }}
          >
            {(entry) => (
              <If when={entry().item} else={<SectionHeading label={entry().heading ?? ""} />}>
                {(item) => (
                  <PickerItemRow
                    item={item()}
                    active={entry().id === projection().activeKey}
                    selected={item().kind === "model" && item().key === props.input.selectedKey}
                    inSearch={pane().kind === "search"}
                    onSelectModel={props.onSelectModel}
                    onSelectAgent={props.onSelectAgent}
                    onToggleFold={toggleFold}
                  />
                )}
              </If>
            )}
          </List>
        </If>
      </View>
    );
  };

  const body = (): JSX.Element => {
    if (catalogUnavailable() && props.loading) return <PickerLoading />;
    if (catalogUnavailable() && props.error) return <PickerError message={props.error} onRetry={props.onRetry} />;
    if (!showRail()) return list();
    return (
      <View class="min-h-0 flex-1 flex-row">
        {/* As wide as its longest name, from 192 (RAIL_WIDTH) to 256, where a longer name truncates; the popover adds it to the list's width. */}
        <View
          class="min-w-48 max-w-64 shrink-0 border-r border-border"
          role="tablist"
          accessibilityLabel="Providers"
          testID="model-picker-rail"
          onLayout={(e) => {
            const width = Math.round(e.bounds.size.width);
            if (width > 0) props.onRailWidth?.(width);
          }}
        >
          <Scroll class="flex-1" contentClass="py-1">
            <Each of={projection().rail} key={(item) => item.key}>
              {(item) => (
                <RailRow
                  label={item().label}
                  leading={
                    <Icon
                      name={modelProviderBrand(item().providerID, item().label)}
                      size={14}
                      color="foreground-muted"
                      testID={`model-picker-rail-provider-icon-${modelProviderBrand(item().providerID, item().label)}`}
                    />
                  }
                  count={item().count}
                  open={item().key === projection().railKey}
                  active={projection().focus === "rail" && item().key === projection().railKey}
                  onPress={() => selectRail(item().key)}
                  onHeight={(row) => setDrawn({ row })}
                  testID={`model-picker-rail-provider-${item().providerID}`}
                />
              )}
            </Each>
          </Scroll>
        </View>
        {list()}
      </View>
    );
  };

  // The chrome as drawn: the picker less its body (modelPickerSize).
  let pickerHeight = 0;
  let bodyHeight = 0;
  const measureChrome = () => {
    if (pickerHeight > 0 && bodyHeight > 0) setDrawn({ chrome: pickerHeight - bodyHeight });
  };
  return (
    <View
      class="min-h-0 flex-1"
      testID="model-picker"
      onLayout={(e) => {
        pickerHeight = e.bounds.size.height;
        measureChrome();
      }}
    >
      <View class="flex-row items-center gap-2 px-3 pt-2">
        <Icon name="opencode" size={16} color="foreground" />
        <UiText size="base" weight="medium" numberOfLines={1} class="flex-1">
          OpenCode
        </UiText>
      </View>
      <SearchInput
        ref={(ref) => (search = ref)}
        value={state().query}
        onChange={(e) => state.set(reduceModelPicker(untracked(state), { kind: "query", query: e.value }))}
        onCompositionChange={(e) => composing.set(e.composing)}
        placeholder={props.input.agents.length ? "Search models and Agents..." : "Search models..."}
        autoFocus
        accessibilityLabel="Search models"
        testID="model-search-input"
      />
      <View
        class="min-h-0 flex-1"
        accessibilityLabel="Models"
        onLayout={(e) => {
          bodyHeight = e.bounds.size.height;
          measureChrome();
        }}
      >
        {body()}
      </View>
    </View>
  );
}

/** PaneHeading: a folded provider counts what it shows. Hidden beside the rail, which already names the open provider. */
function PaneHeading(props: { pane: ComposerPickerPane; hidden?: boolean }) {
  const label = () => {
    const pane = props.pane;
    if (props.hidden || pane.kind !== "provider") return null;
    return `${pane.label}${pane.foldKind === null ? "" : ` · ${pane.shown} of ${pane.total}`}`;
  };
  return <If when={label()}>{(text) => <SectionHeading label={text()} />}</If>;
}

/** ModelBrowserSectionHeading: px 12, pt 8, pb 4, `sm` muted. */
export function SectionHeading(props: { label: string }) {
  return (
    <View class="flex-row items-center gap-2 px-3 pb-1 pt-2">
      <UiText size="sm" color="foreground-muted" class="flex-1">
        {props.label}
      </UiText>
    </View>
  );
}

/**
 * browserRow: min 36, py 8; the content px 12, gap 8, a 16 wide leading slot; hovered surface1, open
 * surface2; the keyboard cursor (browserRowCursor) a 2 px `accent-bright` outline inset 2.
 */
const ROW_CLASS = "group min-h-9 flex-row py-2 hover:bg-surface1 active:bg-surface1 focus-visible:outline-2 focus-visible:outline-accent-bright focus-visible:-outline-offset-2";
const CURSOR_CLASS = "outline-2 outline-accent-bright -outline-offset-2";

/** A rail row the keyboard cursor sits on scrolls into view (IndependentModelList's keyboardIndex). */
function revealWhenActive(active: () => boolean) {
  let row: ViewRef | undefined;
  effect(() => {
    if (active()) row?.reveal({ vertical: "nearest", animated: false });
  });
  return (ref: ViewRef) => (row = ref);
}

function RailRow(props: {
  label: string;
  leading: JSX.Element;
  count: number;
  open: boolean;
  active: boolean;
  onPress: () => void;
  /** Its height as drawn (the picker's row, modelPickerSize). */
  onHeight?: (height: number) => void;
  testID: string;
}) {
  const ref = revealWhenActive(() => props.active);
  return (
    <View
      ref={ref}
      onLayout={(e) => props.onHeight?.(e.bounds.size.height)}
      class={cx(ROW_CLASS, props.open && "bg-surface2 hover:bg-surface2", props.active && CURSOR_CLASS)}
      accessibilityState={{ selected: props.open }}
      role="tab"
      accessibilityLabel={props.label}
      testID={props.testID}
      onPress={props.onPress}
    >
      {/* grow, not flex-1: the row keeps its name's width, so the rail can size to the longest one. */}
      <View class="grow flex-row items-center gap-2 px-3">
        <View class="w-4 items-center justify-center">{props.leading}</View>
        <UiText size="base" numberOfLines={1} class="min-w-0 shrink">
          {props.label}
        </UiText>
        <UiText size="sm" color="foreground-muted" class="ml-auto" style={{ fontVariant: ["tabular-nums"] }}>
          {String(props.count)}
        </UiText>
      </View>
    </View>
  );
}

/** One row of a picker list: a model, a fold or an Agent (PickerItemRow). */
export function PickerItemRow(props: {
  item: ComposerPickerItem;
  active: boolean;
  selected: boolean;
  inSearch: boolean;
  onSelectModel: (model: CatalogModel) => void;
  onSelectAgent: (id: string) => void;
  onToggleFold: (item: Extract<ComposerPickerItem, { kind: "fold" }>) => void;
}) {
  const model = () => props.item.kind === "model" ? props.item : null;
  const fold = () => props.item.kind === "fold" ? props.item : null;
  const agent = () => props.item.kind === "agent" ? props.item : null;
  return (
    <>
      <If when={model()}>
        {(item) => (
          <ModelRow
            row={item().model}
            selected={props.selected}
            providerLabel={props.inSearch ? item().model.providerLabel : undefined}
            tag={props.inSearch && item().tag === "older" ? "Older" : undefined}
            active={props.active}
            onPress={() => props.onSelectModel(item().model.model)}
          />
        )}
      </If>
      <If when={fold()}>
        {(item) => (
          <BrowserRow
            label={foldLabel(item().count)}
            labelMuted
            expanded={item().expanded}
            leading={<Icon name={item().expanded ? "chevron-down" : "chevron-right"} size={14} color="foreground-muted" />}
            active={props.active}
            onPress={() => props.onToggleFold(item())}
            testID={`model-fold-${item().providerID}`}
          />
        )}
      </If>
      <If when={agent()}>
        {(item) => (
          <BrowserRow
            label={item().agent.name}
            description={item().agent.summary}
            // The star icon uses the Agent's own color, muted when it has none.
            leading={<Icon name="star" size={14} color="foreground-muted" runtimeColor={item().agent.agent.color} testID={`model-profile-star-${item().agent.id}`} />}
            active={props.active}
            onPress={() => props.onSelectAgent(item().agent.id)}
            testID={`model-profile-row-${item().agent.id}`}
          />
        )}
      </If>
    </>
  );
}

/** ModelBrowserRow: a label (muted for an action), an inline description, a fold's expanded state. */
function BrowserRow(props: {
  label: string;
  description?: string;
  labelMuted?: boolean;
  expanded?: boolean;
  leading: JSX.Element;
  active: boolean;
  onPress: () => void;
  testID: string;
}) {
  return (
    <View
      class={cx(ROW_CLASS, props.active && CURSOR_CLASS)}
      role="button"
      accessibilityLabel={props.label}
      accessibilityState={props.expanded === undefined ? undefined : { expanded: props.expanded }}
      testID={props.testID}
      onPress={props.onPress}
    >
      <View class="flex-1 flex-row items-center gap-2 px-3">
        <View class="w-4 items-center justify-center">{props.leading}</View>
        <View class="min-w-0 flex-1 shrink flex-row flex-wrap items-baseline gap-x-2">
          <UiText size="base" color={props.labelMuted ? "foreground-muted" : undefined} numberOfLines={1}>
            {props.label}
          </UiText>
          <If when={props.description}>
            <UiText size="sm" color="foreground-muted" class="shrink">
              {props.description}
            </UiText>
          </If>
        </View>
      </View>
    </View>
  );
}

/**
 * ModelRow: the provider glyph, the label, a search result's fold tag (browserRowTag: an outlined
 * `sm` muted label, radius base, px 4), "${provider} · ${id}" in search or the id, the check.
 */
function ModelRow(props: {
  row: ComposerPickerModel;
  selected: boolean;
  providerLabel?: string;
  tag?: string;
  active: boolean;
  onPress: () => void;
}) {
  const description = () => (props.providerLabel ? `${props.providerLabel} · ${props.row.modelId}` : props.row.modelId);
  return (
    <View
      class={cx(ROW_CLASS, props.active && CURSOR_CLASS)}
      role="button"
      accessibilityState={{ selected: props.selected }}
      accessibilityLabel={props.providerLabel ? `${props.row.label}, ${props.providerLabel}` : props.row.label}
      testID={`model-row-${props.row.providerID}-${props.row.modelId}`}
      onPress={props.onPress}
    >
      <View class="flex-1 flex-row items-center gap-2 px-3">
        <View class="w-4 items-center justify-center">
          <Icon
            name={modelProviderBrand(props.row.providerID, props.row.providerLabel)}
            size={14}
            color="foreground-muted"
            testID={`model-row-provider-icon-${modelProviderBrand(props.row.providerID, props.row.providerLabel)}`}
          />
        </View>
        <View class="min-w-0 flex-1 shrink flex-row flex-wrap items-baseline gap-x-2">
          <UiText size="base" numberOfLines={1}>
            {props.row.label}
          </UiText>
          <If when={props.tag}>
            <UiText size="sm" color="foreground-muted" class="rounded-(--radius-legacy-4) border border-border px-1" testID="model-row-tag">
              {props.tag}
            </UiText>
          </If>
          <UiText size="sm" color="foreground-muted" class="shrink">
            {description()}
          </UiText>
        </View>
        <View class="ml-auto flex-row items-center gap-1">
          <View class="w-4 items-center justify-center">
            <If when={props.selected}>
              <Icon name="check" size={14} color="foreground-muted" />
            </If>
          </View>
        </View>
      </View>
    </View>
  );
}

export function PickerLoading() {
  return (
    <View class="items-center gap-2 p-4">
      <Spinner size={14} color="foreground-muted" />
      <UiText size="base" color="foreground-muted">
        Loading
      </UiText>
    </View>
  );
}

export function PickerEmpty(props: { message: string; search?: boolean }) {
  return (
    <View class="items-center gap-2 p-4">
      <If when={props.search}>
        <Icon name="search" size={16} color="foreground-muted" />
      </If>
      <UiText size="base" color="foreground-muted" class="text-center">
        {props.message}
      </UiText>
    </View>
  );
}

/** The catalog's error and retry in either model browser. */
export function PickerError(props: { message: string; onRetry?: () => Promise<void> | undefined }) {
  const retrying = signal(false);
  async function retry() {
    if (untracked(retrying)) return;
    retrying.set(true);
    try {
      await props.onRetry?.();
    } finally {
      retrying.set(false);
    }
  }
  return (
    <View class="items-center gap-2 p-4" role="alert">
      <Icon name="triangle-alert" size={16} color="foreground-muted" />
      <UiText size="base" color="foreground-muted" class="text-center">{props.message}</UiText>
      <If when={props.onRetry}>
        <Button size="sm" disabled={retrying()} onPress={() => void retry()}>{retrying() ? "Retrying..." : "Retry"}</Button>
      </If>
    </View>
  );
}
