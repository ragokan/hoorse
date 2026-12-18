// One set of pages in a sheet or wide-window dialog.
import { computed, effect, Keyboard, type JSX, keymap, List, type ListRef, Scroll, signal, untracked, View, type ViewRef } from "nsh";
import { isCompact, isNative, useOverlayKeys } from "../../../app";
import type { CatalogModel } from "../../../core";
import { householdChrome } from "../../../app/layout/household-chrome";
import { BottomSheet, cx, Icon, type IconName, MOCKUP_WEIGHT, PanelDialog, Pressable, SearchField, SettingsCard, SettingsSection, SHEET_BACKDROP_OPACITY, type SnapPoint, touchFloorSlop, UiText, useSheetHiddenBottom } from "../../../ui";
import { agentModeIcon, effortOptions, modelProviderBrand, permissionModes } from "../logic/agent-controls";
import {
  createPhoneModelPageState,
  type PhoneModelPageAction,
  type PhoneSection,
  projectPhoneModelPage,
  reducePhoneModelPage,
} from "../logic/phone-model-page-view";
import type { AgentControlsModel, SpeedChoice } from "./agent-controls";
import { type ComposerPickerInput, type ComposerPickerItem, listEntries, PickerEmpty, PickerError, PickerItemRow, PickerLoading, SectionHeading } from "./model-picker";

// A row: 44 pt minimum, 16 pt in, 12 pt between its parts. Hover, press and the keyboard ring come from Pressable.
const HOME_ROW = "min-h-11 flex-row items-center gap-3 px-4 py-2 disabled:opacity-50";
// The sheet rests at 72 % of the window: its rows and gaps fit (the 90 % snap shows more when dragged).
const SNAP_POINTS: SnapPoint[] = ["72%", "90%"];
// The open provider's list in the accordion (BrowseList with fit). A row is 36 pt (ROW_CLASS's min-h-9 in
// model-picker.tsx), and the list pads 4 pt below its rows (its contentClass pb-1). It stops at 220 pt, which six
// rows fill, and scrolls past that.
const BROWSE_ROW_HEIGHT = 36;
const BROWSE_LIST_PADDING = 4;
const BROWSE_LIST_MAX = 220;

function fittedListHeight(rows: number): number {
  return Math.min(rows * BROWSE_ROW_HEIGHT + BROWSE_LIST_PADDING, BROWSE_LIST_MAX);
}

export function CompactAgentSettings(props: {
  model: AgentControlsModel;
  label: string;
  input: ComposerPickerInput;
  speed: SpeedChoice | null;
  onSelectSpeed: (id: string) => void;
  onSelectModel: (model: CatalogModel) => void;
}) {
  const m = props.model;
  const open = m.modelPickerOpen;
  const close = () => {
    if (isNative) Keyboard.dismiss();
    m.setModelPickerOpen(false);
    m.refocusOnClose?.();
  };
  useOverlayKeys(open, { modal: true, allowedActions: ["message-input.model-toggle"] });
  return (
    <AgentSettingsPages
      model={m}
      label={props.label}
      input={props.input}
      speed={props.speed}
      onSelectSpeed={props.onSelectSpeed}
      onSelectModel={props.onSelectModel}
      close={close}
    />
  );
}

function AgentSettingsPages(props: Parameters<typeof CompactAgentSettings>[0] & { close: () => void }) {
  const m = props.model;
  const modelPage = signal(false);
  const state = signal(createPhoneModelPageState(untracked(() => props.input)));
  let seeded = untracked(() => props.input.providers.length > 0);
  effect(() => {
    if (!m.modelPickerOpen()) return;
    modelPage.set(false);
    if (isNative) Keyboard.dismiss();
  });
  effect(() => {
    const input = props.input;
    if (seeded || !input.providers.length) return;
    seeded = true;
    state.set({ ...createPhoneModelPageState(input), query: untracked(state).query });
  });
  const dispatch = (action: PhoneModelPageAction) => state.update((current) => reducePhoneModelPage(current, action));
  const query = (value: string) => dispatch({ kind: "query", query: value });
  const back = () => {
    if (isNative) Keyboard.dismiss();
    modelPage.set(false);
  };
  const cancel = () => {
    if (!untracked(modelPage)) return props.close();
    if (untracked(state).query.trim()) query("");
    else back();
  };
  effect(() => {
    if (m.modelPickerOpen() && !isCompact()) return keymap.bind("escape", cancel, { when: "always", overFocused: true });
  });

  const selectModel = (model: CatalogModel) => {
    props.onSelectModel(model);
    back();
  };
  const selectAgent = (id: string) => {
    m.selectAgent(id);
    props.close();
  };
  const id = () => modelPage() ? "agent-controls-model-browser-sheet" : "agent-controls-model-sheet";
  const search = () => (
    <View class="shrink-0 flex-row items-center gap-2 border-t border-border px-6 py-3">
      <SearchField
        value={state().query}
        onChange={query}
        placeholder={props.input.agents.length ? "Search models and Agents" : "Search models"}
        clearAccessibilityLabel="Clear search"
        testID="model-search-input"
        clearTestID="model-search-input-clear"
      />
    </View>
  );
  const pages = () => (
    <>
      <View class="shrink-0 flex-row items-center gap-2 px-4 pb-3 md:border-b md:border-border">
        <If when={modelPage()}>
          <DialogButton icon="arrow-left" label="Back" testID="agent-settings-back" onPress={back} />
        </If>
        <UiText size="base" weight={MOCKUP_WEIGHT[650]} tracking="tight" class="ml-1.5 min-w-0 flex-1" numberOfLines={1}>
          {modelPage() ? "Model" : "Select model"}
        </UiText>
        <DialogButton icon="x" label="Close" testID="agent-settings-close" onPress={props.close} />
      </View>
      <If when={modelPage()} else={
        <AgentSettingsHome
          model={m}
          label={props.label}
          speed={props.speed}
          onSelectSpeed={props.onSelectSpeed}
          onOpenModel={() => {
            if (isNative) Keyboard.dismiss();
            const input = untracked(() => props.input);
            seeded = input.providers.length > 0;
            state.set(createPhoneModelPageState(input));
            modelPage.set(true);
          }}
        />
      }>
        <CompactModelPage
          input={props.input}
          state={state()}
          loading={m.loading()}
          error={m.error()}
          onRetry={m.retryCatalog}
          onDispatch={dispatch}
          onSelectModel={selectModel}
          onSelectAgent={selectAgent}
        />
      </If>
    </>
  );
  return (
    <If when={isCompact()} else={
      <PanelDialog open={m.modelPickerOpen()} onClose={props.close} accessibilityLabel="Select model" placement="center" width={520} height={640}>
        <View class="min-h-0 shrink grow overflow-hidden rounded-(--radius-container) border border-border-accent-over-page bg-surface1" testID={id()}>
          {pages()}
          <If when={modelPage()}>{search()}</If>
        </View>
      </PanelDialog>
    }>
      <BottomSheet
        open={m.modelPickerOpen()}
        overlayClaim={false}
        onClose={props.close}
        backEnabled={modelPage()}
        onBack={cancel}
        snapPoints={SNAP_POINTS}
        backdropOpacity={SHEET_BACKDROP_OPACITY}
        accessibilityLabel={modelPage() ? "Model" : "Select model"}
        footer={modelPage() ? search() : undefined}
        testID="agent-settings-bottom-sheet"
      >
        <View class="min-h-0 flex-1" testID={id()}>{pages()}</View>
      </BottomSheet>
    </If>
  );
}

/** The sheet's back and close: one 34 pt surface2 disc (the mockup's close) with a 44 pt touch target; hover and press one step up. */
function DialogButton(props: { icon: IconName; label: string; testID: string; onPress: () => void }) {
  return (
    <Pressable
      highlight="surface3"
      focusRing="inside"
      class="group size-[34px] items-center justify-center rounded-(--radius-control) bg-surface2"
      accessibilityLabel={props.label}
      testID={props.testID}
      hitSlop={touchFloorSlop(34)}
      onPress={props.onPress}
    >
      <Icon name={props.icon} size={16} color="foreground-secondary" class="group-active:tint-foreground" />
    </Pressable>
  );
}

function AgentSettingsHome(props: {
  model: AgentControlsModel;
  label: string;
  speed: SpeedChoice | null;
  onSelectSpeed: (id: string) => void;
  onOpenModel: () => void;
}) {
  const m = props.model;
  const hiddenBottom = useSheetHiddenBottom();
  let modelRow: ViewRef | undefined;
  let tookFocus = false;
  return (
    <Scroll
      class="min-h-0 flex-1"
      contentClass="gap-3 px-4"
      contentStyle={{ paddingBottom: 24 + hiddenBottom() }}
      scrollbar={false}
      keyboardDismissMode={isNative ? "on-drag" : "none"}
      testID="agent-controls-settings-list"
    >
      <SettingsCard>
        <Pressable
          ref={(node) => { modelRow = node; }}
          highlight="surface2"
          focusRing="inside"
          class={HOME_ROW}
          testID="agent-controls-model"
          accessibilityLabel={`Select model (${props.label})`}
          disabled={m.disabled()}
          onPress={props.onOpenModel}
          onLayout={() => {
            if (isNative || tookFocus || m.disabled()) return;
            tookFocus = true;
            modelRow?.focus();
          }}
        >
          <UiText>Model</UiText>
          <View class="min-w-0 flex-1 flex-row items-center justify-end gap-1.5">
            <Icon name={modelProviderBrand(m.selectedModel()?.providerID)} size={16} color="status-warning" />
            <UiText size="base" color="foreground-secondary" numberOfLines={1} class="min-w-0 shrink">{props.label}</UiText>
          </View>
          <Icon name="chevron-right" size={16} color="foreground-secondary" strokeWidth={2} />
        </Pressable>
      </SettingsCard>
      <If when={m.thinking()}>
        {(option) => (
          <SettingsSection title="Thinking" flush testID="agent-controls-thinking">
            <SettingsCard role="radiogroup" accessibilityLabel="Thinking">
              <Each of={effortOptions(option().model)} key={(eo) => eo.id}>
                {(eo, index) => (
                  <ChoiceRow
                    testID={`session-variant:${eo().id}`}
                    label={eo().label}
                    hint={eo().description}
                    meter={effortMeter(index(), effortOptions(option().model).length)}
                    selected={option().value === eo().id}
                    divided={index() > 0}
                    disabled={m.disabled()}
                    onPress={() => m.selectEffort(eo().id)}
                  />
                )}
              </Each>
            </SettingsCard>
          </SettingsSection>
        )}
      </If>
      <If when={props.speed}>
        {(speed) => (
          <SettingsSection title="Speed" flush testID="agent-speed-selector">
            <SettingsCard role="radiogroup" accessibilityLabel="Speed">
              <Each of={speed().options} key={(option) => option.id}>
                {(option, index) => (
                  <ChoiceRow
                    testID={`session-speed:${option().id}`}
                    label={option().label}
                    hint={option().description}
                    icon="gauge"
                    selected={speed().model.id === option().id}
                    divided={index() > 0}
                    disabled={m.disabled()}
                    onPress={() => props.onSelectSpeed(option().id)}
                  />
                )}
              </Each>
            </SettingsCard>
          </SettingsSection>
        )}
      </If>
      <If when={householdChrome().codingTools && m.showMode()}>
        <SettingsSection title="Mode" flush>
          <SettingsCard role="radiogroup" accessibilityLabel="Mode" testID="mode-control">
            <If when={!permissionModes.some(({ id }) => id === m.permission().id)}>
              <ChoiceRow testID={`mode-option-${m.permission().id}`} label={m.permission().label} hint={m.permission().description} selected disabled />
            </If>
            <Each of={[...permissionModes]}>
              {(mode, index) => (
                <ChoiceRow
                  testID={`mode-option-${mode().id}`}
                  label={mode().label}
                  hint={mode().description}
                  icon={agentModeIcon(mode().id)}
                  warning={mode().id === "allow"}
                  selected={m.permission().id === mode().id}
                  divided={index() > 0 || !permissionModes.some(({ id }) => id === m.permission().id)}
                  disabled={m.disabled()}
                  onPress={() => m.selectMode(mode().id)}
                />
              )}
            </Each>
          </SettingsCard>
        </SettingsSection>
      </If>
    </Scroll>
  );
}

function ChoiceRow(props: {
  testID: string;
  label: string;
  hint?: string;
  icon?: IconName;
  meter?: IconName;
  warning?: boolean;
  selected: boolean;
  divided?: boolean;
  disabled: boolean;
  onPress?: () => void;
}) {
  // The chosen row takes `choice-tint` (the accent at 6 %, neutral in Pro Dark), a medium label and the accent check. A warning row (Full access) is orange only while it is chosen, and stays unfilled.
  // A row stays mounted while the choice moves, so its tint and colour are computed, not read once at mount.
  const tinted = computed(() => props.selected && !props.warning);
  const warningOn = computed(() => props.warning && props.selected);
  return (
    <Pressable
      role="radio"
      highlight="surface2"
      focusRing="inside"
      class={cx(HOME_ROW, props.divided && "border-t border-border", tinted() && "bg-choice-tint")}
      accessibilityLabel={props.label}
      accessibilityHint={props.hint}
      accessibilityState={{ checked: props.selected, disabled: props.disabled }}
      disabled={props.disabled}
      testID={props.testID}
      onPress={() => props.onPress?.()}
    >
      <If when={props.meter}>{(meter) => <Icon name={meter()} size={22} color={props.selected ? "accent-bright" : "foreground-secondary"} />}</If>
      <If when={props.icon}>{(icon) => <Icon name={icon()} size={20} color={warningOn() ? "status-warning" : "foreground-muted"} />}</If>
      <View class="min-w-0 flex-1">
        <UiText color={warningOn() ? "status-warning" : "foreground"} weight={tinted() ? MOCKUP_WEIGHT[550] : undefined} numberOfLines={1} leading="base">{props.label}</UiText>
        <If when={props.hint}>
          <UiText size="sm" color="foreground-muted" class="mt-px" leading="sm">{props.hint}</UiText>
        </If>
      </View>
      <Icon name="check" size={20} strokeWidth={2.2} color={warningOn() ? "status-warning" : "accent-bright"} class={props.selected ? undefined : "opacity-0"} />
    </Pressable>
  );
}

const EFFORT_METERS = ["effort-level-1", "effort-level-2", "effort-level-3", "effort-level-4", "effort-level-5"] as const satisfies readonly IconName[];

/**
 * A Thinking row's level meter, by its place in the provider's list (decorative, no data): the first effort lights one
 * bar and the last all five, the rest spread evenly between (five efforts light 1 to 5, as the mockup's).
 */
function effortMeter(index: number, count: number): IconName {
  const lit = count <= 1 ? 5 : 1 + Math.round((index * 4) / (count - 1));
  return EFFORT_METERS[lit - 1];
}

function CompactModelPage(props: {
  input: ComposerPickerInput;
  state: Parameters<typeof projectPhoneModelPage>[1];
  loading: boolean;
  error: string | null;
  onRetry?: () => Promise<void> | undefined;
  onDispatch: (action: PhoneModelPageAction) => void;
  onSelectModel: (model: CatalogModel) => void;
  onSelectAgent: (id: string) => void;
}) {
  const page = computed(() => projectPhoneModelPage(props.input, props.state));
  const hiddenBottom = useSheetHiddenBottom();
  let tookFocus = false;
  const focusSection = (ref: ViewRef) => {
    if (tookFocus) return;
    tookFocus = true;
    ref.reveal({ vertical: "nearest", animated: false });
    if (!isNative) ref.focus();
  };
  const browse = () => { const current = page(); return current.kind === "browse" ? current : null; };
  const search = () => { const current = page(); return current.kind === "search" ? current : null; };
  const noMatches = () => { const current = page(); return current.kind === "noMatches" ? current.query : null; };
  const row = (item: () => ComposerPickerItem, inSearch: boolean): JSX.Element => (
    <PickerItemRow
      item={item()}
      active={false}
      selected={item().kind === "model" && item().key === props.input.selectedKey}
      inSearch={inSearch}
      onSelectModel={props.onSelectModel}
      onSelectAgent={props.onSelectAgent}
      onToggleFold={(fold) => props.onDispatch({ kind: "toggleFold", providerID: fold.providerID, expanded: !fold.expanded })}
    />
  );
  return (
    <View class="min-h-0 flex-1" testID="phone-model-page">
      <If when={!props.input.providers.length && props.loading}><PickerLoading /></If>
      <If when={!props.input.providers.length && !props.loading ? props.error : null}>
        {(error) => <PickerError message={error()} onRetry={props.onRetry} />}
      </If>
      <If when={!props.input.providers.length && !props.loading && !props.error}>
        <PickerEmpty message="No models available on this host. Check Models and Accounts in Settings." />
      </If>
      <If when={noMatches() && (props.input.providers.length || props.input.agents.length)}>
        <PickerEmpty message={`No models match "${noMatches()}"`} search />
      </If>
      <If when={search()}>
        {(result) => (
          <View class="min-h-0 flex-1 px-4 py-2" style={{ paddingBottom: 8 + hiddenBottom() }}>
            <SettingsCard class="min-h-0 shrink">
              <Scroll
                class="min-h-0 shrink"
                contentStyle={{ paddingBottom: 4 }}
                scrollbar={false}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="none"
                testID="phone-model-search-results"
              >
                <List viewport="parent" each={listEntries(result())} keyExtractor={(entry) => entry.id} estimatedItemSize={36}>
                  {(entry) => (
                    <If when={entry().item} else={<SectionHeading label={entry().heading ?? ""} />}>
                      {(item) => row(item, true)}
                    </If>
                  )}
                </List>
              </Scroll>
            </SettingsCard>
          </View>
        )}
      </If>
      <If when={browse()}>
        {(current) => (
          <If when={current().showSectionHeaders} else={
            <BrowseList class="min-h-0 flex-1" testID="compact-model-list" items={current().body?.items ?? []} selectedKey={props.input.selectedKey} row={(item) => row(item, false)} />
          }>
            <Scroll
              class="min-h-0 flex-1"
              contentClass="gap-2 px-4 pt-2"
              contentStyle={{ paddingBottom: 16 + hiddenBottom() }}
              scrollbar={false}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode={isNative ? "on-drag" : "none"}
            >
              <Each of={current().sections} key={(section) => section.key}>
                {(section) => (
                  <SettingsCard>
                    <SectionTrigger
                      section={section()}
                      onToggle={() => props.onDispatch({ kind: "toggleSection", key: section().key })}
                      onPageFocus={focusSection}
                    />
                    <If when={section().expanded}>
                      <BrowseList fit class="shrink-0" testID="compact-model-list" items={current().body?.items ?? []} selectedKey={props.input.selectedKey} row={(item) => row(item, false)} />
                    </If>
                  </SettingsCard>
                )}
              </Each>
            </Scroll>
          </If>
        )}
      </If>
    </View>
  );
}

/**
 * The open provider's models and folds in a List (virtualized: only the rows near its viewport exist). It opens at
 * the selected model, bottom-aligned as the row's reveal was, once; later changes of the selection don't move it.
 */
function BrowseList(props: {
  items: readonly ComposerPickerItem[];
  selectedKey: string | null;
  class: string;
  testID: string;
  /** The accordion's open provider: its list is its rows up to BROWSE_LIST_MAX, not the space it is given. */
  fit?: boolean;
  row: (item: () => ComposerPickerItem) => JSX.Element;
}) {
  const hiddenBottom = useSheetHiddenBottom();
  // A computed, so the fitted height follows the provider's rows (a fold opening, say), not their count at mount.
  const listStyle = computed(() => (props.fit ? { height: fittedListHeight(props.items.length) } : undefined));
  const list = signal<ListRef | undefined>(undefined);
  let revealed = false;
  effect(() => {
    const ref = list();
    if (!ref || revealed) return;
    const index = props.items.findIndex((item) => item.kind === "model" && item.key === props.selectedKey);
    if (index < 0) return;
    revealed = true;
    ref.scrollToIndex({ index, viewPosition: 1, animated: false });
  });
  return (
    <List
      ref={(node) => list.set(node)}
      each={props.items}
      keyExtractor={(item) => item.key}
      estimatedItemSize={BROWSE_ROW_HEIGHT}
      class={props.class}
      style={listStyle()}
      testID={props.testID}
      contentStyle={{ paddingBottom: BROWSE_LIST_PADDING + (props.fit ? 0 : hiddenBottom()) }}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={isNative ? "on-drag" : "none"}
    >
      {(item) => props.row(item)}
    </List>
  );
}

function SectionTrigger(props: { section: PhoneSection; onToggle: () => void; onPageFocus: (ref: ViewRef) => void }) {
  let sectionRow: ViewRef | undefined;
  const label = () => props.section.label;
  const count = () =>
    props.section.shown < props.section.total ? `${props.section.shown} of ${props.section.total}` : String(props.section.total);
  const countText = () => <UiText size="sm" color="foreground-secondary" style={{ fontVariant: ["tabular-nums"] }}>{props.section.expanded ? ` · ${count()}` : count()}</UiText>;
  return (
    <Pressable
      ref={(node) => { sectionRow = node; }}
      highlight="surface2"
      focusRing="inside"
      class={cx("min-h-11 min-w-0 flex-row items-center gap-2 px-3", props.section.expanded && "border-b border-border")}
      accessibilityLabel={label()}
      accessibilityState={{ expanded: props.section.expanded }}
      testID={`model-picker-section-provider-${props.section.providerID}`}
      onPress={props.onToggle}
      onLayout={() => {
        if (props.section.expanded && sectionRow) props.onPageFocus(sectionRow);
      }}
    >
      <View class="w-4 items-center justify-center">
        <Icon
          name={modelProviderBrand(props.section.providerID, props.section.label)}
          size={14}
          color={props.section.expanded ? "foreground" : "foreground-muted"}
        />
      </View>
      <View class="min-w-0 flex-1 flex-row items-baseline">
        <UiText weight={props.section.expanded ? "medium" : "normal"} numberOfLines={1} class="shrink">{label()}</UiText>
        <If when={props.section.expanded}>{countText()}</If>
      </View>
      <If when={!props.section.expanded}>{countText()}</If>
      <Icon name={props.section.expanded ? "chevron-up" : "chevron-down"} size={16} color="foreground-muted" />
    </Pressable>
  );
}
