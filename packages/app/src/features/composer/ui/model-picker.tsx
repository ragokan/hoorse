// The model picker's body: NSH's Command over one list with a heading per provider (it owns the search,
// the highlight, the keys and what a screen reader hears), its rows, the "Older" tag, headings, fold rows and
// empty states; pointer sizing. The phone's accordion draws the same rows through PickerItemRow. The rows
// are logic/model-picker-view.ts. By the owner's request (docs/contracts.md): no Agents pane and no Create
// Agent row; the configured Agents are found through search. There is no Agent editor modal (Edit Agents, a
// row's edit action; see README).
import { computed, effect, type JSX, signal, untracked, View } from "nsh";
import { Command, type CommandItem, type CommandRef } from "nsh/base";
import type { Agent, CatalogModel, ModelRef, Provider } from "../../../core";
import { compareModelOrder, modelKey, selectableModels } from "../../../core";
import { isModeAgent } from "../../../core/ext";
import { Button, cx, Icon, lineHeight, scopedInputWeightClass, Spinner, textSize, UiText } from "../../../ui";
import { effortLabel, modelProviderBrand, permissionMode, resolveEffort, resolvePermissions } from "../logic/agent-controls";
import {
  foldLabel,
  listRows,
  type ModelPickerInput,
  type PickerAgent,
  type PickerGroup,
  type PickerItem,
  type PickerModel,
  type PickerPane,
  resolveModelPickerHeight,
} from "../logic/model-picker-view";
import { baseModel } from "../logic/model-speed";

/** The popover's width: the list column the two-pane picker had. */
const PICKER_WIDTH = 368;
/** A row: min 36, py 8 around its text line. The title is pt 8 above the same line. */
const ROW_MIN_HEIGHT = 36;
const ROW_PADDING = 16;
const TITLE_TOP = 8;
/** A disabled row after the last one: the room below it that the list scrolls to. */
const END_PAD_ID = "end-pad";
const END_PAD_HEIGHT = 32;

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
 * The picker's chrome (the title and the search bar) and a row's height as last drawn (ModelPickerBody measures them):
 * they follow the type scale and the platform's line. Until the first draw, the Mac's at its default size.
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

/** The popover's one size while it is open (resolveModelPickerHeight), within `room` once measured. */
export function modelPickerSize(input: ComposerPickerInput, room?: number) {
  return { width: PICKER_WIDTH, height: resolveModelPickerHeight(input, { ...drawn(), room }) };
}

interface ListEntry {
  id: string;
  heading?: string;
  item?: ComposerPickerItem;
}

/** The phone's search results carry headings between their groups; every other pane is a flat list. */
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

/** What a row says to a screen reader: a search result names its provider too. */
function itemLabel(item: ComposerPickerItem, inSearch: boolean) {
  if (item.kind === "model") return inSearch ? `${item.model.label}, ${item.model.providerLabel}` : item.model.label;
  return item.kind === "fold" ? foldLabel(item.count) : item.agent.name;
}

/** Mounted only while the popover is open, so every opening starts from the current selection. */
export function ModelPickerBody(props: {
  input: ComposerPickerInput;
  loading: boolean;
  error: string | null;
  onRetry?: () => Promise<void> | undefined;
  onSelectModel: (model: CatalogModel) => void;
  onSelectAgent: (id: string) => void;
  /** The search has text: the popover keeps Escape for clearing it instead of closing. */
  onSearchActive?: (active: boolean) => void;
  /** Hands the popover the Escape that clears the search. */
  bindSearchCancel?: (cancel: () => void) => void;
}) {
  const query = signal("");
  const folds = signal<Readonly<Record<string, boolean>>>({});
  const inSearch = () => query().trim().length > 0;
  const rows = computed(() => listRows(props.input, { query: query(), foldOverrides: folds() }));
  const rowById = computed(() => new Map(rows().map((row) => [row.item.key, row])));
  const groupByLabel = computed(() => new Map(rows().flatMap(({ group }) => (group ? [[group.label, group] as const] : []))));
  const items = computed<CommandItem[]>(() => {
    const list = rows().map(({ item, group }) => ({
      id: item.key,
      label: itemLabel(item, inSearch()),
      group: group?.label ?? null,
      checked: item.kind === "model" && item.key === props.input.selectedKey,
    }));
    return list.length ? [...list, { id: END_PAD_ID, label: "End of list", group: list[list.length - 1]!.group, disabled: true }] : list;
  });
  const catalogUnavailable = () => props.input.providers.length === 0;

  let command: CommandRef | undefined;
  // The highlight opens on the selected model, also for a catalog that arrives after the popover opened.
  let placed = false;
  effect(() => {
    if (placed || rows().length === 0) return;
    placed = true;
    const key = props.input.selectedKey;
    if (key && !untracked(inSearch) && untracked(rowById).has(key)) queueMicrotask(() => command?.highlight(key));
  });
  // The search keeps the focus. Escape goes to the popover first: while the search has text it stays open and clears it.
  effect(() => props.onSearchActive?.(query().length > 0));
  props.bindSearchCancel?.(() => query.set(""));

  const choose = (id: string) => {
    const item = untracked(rowById).get(id)?.item;
    if (item?.kind === "model") props.onSelectModel(item.model.model);
    else if (item?.kind === "agent") props.onSelectAgent(item.agent.id);
    else if (item) {
      folds.set({ ...untracked(folds), [item.providerID]: !item.expanded });
      command?.focus();
    }
  };

  // The chrome as drawn: the title and the search bar, and a row from the title's text line, as tall as the rows' (modelPickerSize).
  let title = 0;
  let bar = 0;
  const measureChrome = () => {
    if (title > 0 && bar > 0) setDrawn({ chrome: title + bar + 1, row: Math.max(ROW_MIN_HEIGHT, title - TITLE_TOP + ROW_PADDING) });
  };
  return (
    <View class="min-h-0 flex-1" testID="model-picker">
      <Command
        ref={(node) => (command = node)}
        items={items()}
        filterable={false}
        separator={false}
        query={query()}
        onQueryChange={(event) => query.set(event.query)}
        onSelect={(event) => choose(event.id)}
        autoFocus
        placeholder={props.input.agents.length ? "Search models and Agents..." : "Search models..."}
        accessibilityLabel="Models"
        searchAccessibilityLabel="Search models"
        class="min-h-0 flex-1"
        listClass="min-h-0 flex-1"
        header={
          <View
            class="flex-row items-center gap-2 px-3 pt-2"
            onLayout={(e) => {
              title = e.bounds.size.height;
              measureChrome();
            }}
          >
            <Icon name="opencode" size={16} color="foreground" />
            <UiText size="base" weight="medium" numberOfLines={1} class="flex-1">
              OpenCode
            </UiText>
          </View>
        }
        // The prefix stretches to the bar's height, which is what the popover's chrome measures.
        searchPrefix={
          <View
            class="items-center justify-center self-stretch"
            onLayout={(e) => {
              bar = e.bounds.size.height;
              measureChrome();
            }}
          >
            <Icon name="search" size={14} color="foreground-muted" />
          </View>
        }
        searchBarClass="flex-row items-center gap-2 border-b border-border px-3"
        searchClass={cx("m-0 min-w-0 flex-1 border-0 bg-transparent p-0 py-4 text-foreground placeholder:text-foreground-muted", textSize.base, lineHeight.base, scopedInputWeightClass())}
        itemClass="hover:bg-interaction-highlight focus:bg-interaction-highlight"
        renderGroup={(group) => {
          const provider = () => groupByLabel().get(group.heading);
          return (
            <SectionHeading
              tall
              label={group.heading}
              leading={
                <If when={provider()?.providerID}>
                  {(id) => {
                    const brand = modelProviderBrand(id(), group.heading);
                    return <Icon name={brand} size={14} color="foreground-muted" testID={`model-picker-provider-icon-${brand}`} />;
                  }}
                </If>
              }
              count={provider()?.shown}
              testID={provider()?.providerID ? `model-picker-provider-${provider()?.providerID}` : undefined}
            />
          );
        }}
        renderItem={(entry) => {
          if (entry.id === END_PAD_ID) return <View style={{ height: END_PAD_HEIGHT }} />;
          const row = () => rowById().get(entry.id);
          return (
            <If when={row()}>
              {(current) => <PickerItemBody item={current().item} selected={entry.checked} inSearch={inSearch()} />}
            </If>
          );
        }}
        empty={
          <>
            <If when={catalogUnavailable() && props.loading}>
              <PickerLoading />
            </If>
            <If when={catalogUnavailable() && !props.loading ? props.error : null}>{(message) => <PickerError message={message()} onRetry={props.onRetry} />}</If>
            <If when={catalogUnavailable() && !props.loading && !props.error}>
              <PickerEmpty message="No models available on this host. Check Models and Accounts in Settings." />
            </If>
            <If when={!catalogUnavailable()}>
              <PickerEmpty message={`No models match "${query().trim()}"`} search />
            </If>
          </>
        }
      />
    </View>
  );
}

/**
 * ModelBrowserSectionHeading: px 12, pt 8, pb 4, `sm` muted, with the provider's mark and the models it shows when it heads one.
 * `tall`: a row's height with its text at the bottom, so the Mac's list keeps one grid (resolveModelPickerHeight).
 */
export function SectionHeading(props: { label: string; leading?: JSX.Element; count?: number; tall?: boolean; testID?: string }) {
  return (
    <View class={cx("flex-row gap-2 px-3 pb-1", props.tall ? "min-h-9 items-end" : "items-center pt-2")} testID={props.testID}>
      {props.leading}
      <UiText size="sm" color="foreground-muted" class="flex-1">
        {props.label}
      </UiText>
      <If when={props.count !== undefined}>
        <UiText size="sm" color="foreground-muted" style={{ fontVariant: ["tabular-nums"] }}>
          {String(props.count)}
        </UiText>
      </If>
    </View>
  );
}

/** The phone's press target: hovered surface1, the keyboard focus a 2 px `accent-bright` outline inset 2. */
const ROW_CLASS = "group flex-row hover:bg-surface1 active:bg-surface1 focus-visible:outline-2 focus-visible:outline-accent-bright focus-visible:-outline-offset-2";

/** One row of the phone's list: a model, a fold or an Agent, in its press target. The Mac's Command draws the same PickerItemBody in its own rows. */
export function PickerItemRow(props: {
  item: ComposerPickerItem;
  selected: boolean;
  inSearch: boolean;
  onSelectModel: (model: CatalogModel) => void;
  onSelectAgent: (id: string) => void;
  onToggleFold: (item: Extract<ComposerPickerItem, { kind: "fold" }>) => void;
}) {
  const press = () => {
    const item = props.item;
    if (item.kind === "model") props.onSelectModel(item.model.model);
    else if (item.kind === "fold") props.onToggleFold(item);
    else props.onSelectAgent(item.agent.id);
  };
  const state = () => {
    const item = props.item;
    if (item.kind === "model") return { selected: props.selected };
    return item.kind === "fold" ? { expanded: item.expanded } : undefined;
  };
  return (
    <View class={ROW_CLASS} role="button" accessibilityLabel={itemLabel(props.item, props.inSearch)} accessibilityState={state()} onPress={press}>
      <PickerItemBody item={props.item} selected={props.selected} inSearch={props.inSearch} />
    </View>
  );
}

/** What a row shows, in its own padding: min 36, py 8, px 12, gap 8, a 16 wide leading slot. */
const BODY_CLASS = "min-h-9 w-full flex-row items-center gap-2 px-3 py-2";

function PickerItemBody(props: { item: ComposerPickerItem; selected: boolean; inSearch: boolean }) {
  const model = () => props.item.kind === "model" ? props.item : null;
  const fold = () => props.item.kind === "fold" ? props.item : null;
  const agent = () => props.item.kind === "agent" ? props.item : null;
  return (
    <>
      <If when={model()}>
        {(item) => (
          <ModelRowBody
            row={item().model}
            selected={props.selected}
            providerLabel={props.inSearch ? item().model.providerLabel : undefined}
            tag={props.inSearch && item().tag === "older" ? "Older" : undefined}
          />
        )}
      </If>
      <If when={fold()}>
        {(item) => (
          <BrowserRowBody
            label={foldLabel(item().count)}
            labelMuted
            leading={<Icon name={item().expanded ? "chevron-down" : "chevron-right"} size={14} color="foreground-muted" />}
            testID={`model-fold-${item().providerID}`}
          />
        )}
      </If>
      <If when={agent()}>
        {(item) => (
          <BrowserRowBody
            label={item().agent.name}
            description={item().agent.summary}
            // The star icon uses the Agent's own color, muted when it has none.
            leading={<Icon name="star" size={14} color="foreground-muted" runtimeColor={item().agent.agent.color} testID={`model-profile-star-${item().agent.id}`} />}
            testID={`model-profile-row-${item().agent.id}`}
          />
        )}
      </If>
    </>
  );
}

/** A label (muted for an action) and an inline description. */
function BrowserRowBody(props: { label: string; description?: string; labelMuted?: boolean; leading: JSX.Element; testID: string }) {
  return (
    <View class={BODY_CLASS} testID={props.testID}>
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
  );
}

/**
 * ModelRowBody: the provider glyph, the label, a search result's fold tag (browserRowTag: an outlined
 * `sm` muted label, radius base, px 4), the provider and id in search or the id, the check.
 */
function ModelRowBody(props: { row: ComposerPickerModel; selected: boolean; providerLabel?: string; tag?: string }) {
  const description = () => (props.providerLabel ? `${props.providerLabel} · ${props.row.modelId}` : props.row.modelId);
  return (
    <View class={BODY_CLASS} testID={`model-row-${props.row.providerID}-${props.row.modelId}`}>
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
