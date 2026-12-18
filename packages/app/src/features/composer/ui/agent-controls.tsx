// The toolbar's model, thinking, speed and mode controls, the base model's label, pointer sizing.
// Narrow panes use the same controls in the agent settings dialog.
import { type Accessor, cleanup, computed, effect, fontScale, safeAreaInsets, signal, untracked, View, type ViewRef, windowSize } from "nsh";
import { isCompact, isNative, useOverlayKeys } from "../../../app";
import type { Agent, CatalogModel, ModelRef, Provider } from "../../../core";
import { householdChrome } from "../../../app/layout/household-chrome";
import { appearanceSettings, BookTextProvider, cx, DEFAULT_APPEARANCE_SETTINGS, fontSizes, Popover, roomOnSide, UiText } from "../../../ui";
import {
  agentModeIcon,
  effortOptions,
  getAgentControlHint,
  modelProviderBrand,
  permissionModes,
  resolveModelChoice,
} from "../logic/agent-controls";
import { baseModel, modelSpeeds, pickModelAtSpeed } from "../logic/model-speed";
import { controlDensity, type ControlDensity, foldedControls } from "../logic/control-density";
import { composerToolbarGeometry, TOOLBAR_LABEL_PADDING, TOOLBAR_PILL_GAP, touchComposerControls, type ToolbarLabelSize } from "../logic/geometry";
import { rememberedModelSpeed, rememberModelSpeed } from "../speed-preferences";
import { buildPickerInput, MODEL_PICKER_RAIL_WIDTH, ModelPickerBody, modelPickerSize } from "./model-picker";
import { CompactAgentSettings } from "./compact-agent-settings";
import { toolbarLabelProps, toolbarLabelSize, ToolbarPill, ToolbarSelect } from "./toolbar";

export interface AgentControlsModel {
  agents: Accessor<readonly Agent[]>;
  models: Accessor<readonly CatalogModel[]>;
  providers: Accessor<readonly Provider[]>;
  loading: Accessor<boolean>;
  error: Accessor<string | null>;
  retryCatalog?: () => Promise<void> | undefined;
  /** The model the session runs (the agent's or the host's default when it has none). */
  selectedModel: Accessor<ModelRef | null>;
  /** The host's default model: it never folds behind Older models. */
  defaultModel: Accessor<ModelRef | null>;
  selectedAgent: Accessor<string | undefined>;
  modelLabel: Accessor<string>;
  /** The model's thinking levels and the chosen one (null: no levels, the control hides). */
  thinking: Accessor<{ model: CatalogModel; value: string; label: string } | null>;
  permission: Accessor<{ id: string; label: string; description?: string }>;
  disabled: Accessor<boolean>;
  /** Whether the mode is known or editable on this surface. */
  showMode: Accessor<boolean>;
  modelPickerOpen: Accessor<boolean>;
  setModelPickerOpen: (open: boolean) => void;
  selectModel: (model: ModelRef) => void;
  selectAgent: (id: string) => void;
  selectEffort: (variant: string) => void;
  selectMode: (modeId: string) => void;
  /** A picker/select/sheet just closed: the composer refocuses its editor (desktop), as the
   * `onDropdownClose` focus handling does, so typing continues where it left off. */
  refocusOnClose?: () => void;
}

/**
 * The controls row: a row, gap 4, clipped on pointer layouts. Touch leaves it unclipped so each pill's press
 * slop reaches the 44 pt floor instead of being cut by the row. `labelSize` picks the picker labels' step: the in-session `picker`
 * (default, 14 pt pointer) or the New session screen's `content` (15.5 pt pointer, the composer input's size);
 * touch layouts always keep the touch picker metrics.
 */
export function AgentControls(props: { model: AgentControlsModel; labelSize?: ToolbarLabelSize }) {
  const m = props.model;
  const availableWidth = signal(0);
  const speed = computed(() => speedChoice(m));
  // The density follows the width with hysteresis: from the one it holds, so it is derived with its previous value.
  const density = computed((previous: ControlDensity | undefined): ControlDensity => {
    const width = availableWidth();
    const compactLayout = isCompact();
    const current = previous ?? (compactLayout ? "compact" : "full");
    if (!width) return current;
    return controlDensity(width, current, {
      thinking: Boolean(m.thinking()),
      mode: householdChrome().codingTools && m.showMode(),
      speed: speed()?.label,
      fontScale: isNative ? fontScale() : appearanceSettings().uiBaseFontSize / DEFAULT_APPEARANCE_SETTINGS.pointer.uiBaseFontSize,
      // The pointer floors scale with the picker label's actual text size against the 13 pt they were drawn for.
      labelScale: Math.max(1, (isNative ? fontScale() : 1) * fontSizes()[toolbarLabelSize(props.labelSize)] / 13),
      labelSize: props.labelSize ?? "picker",
      compact: compactLayout,
      touch: touchComposerControls(),
    });
  });
  const compact = () => foldedControls(density());
  const full = () => density() === "full";
  const geometry = () => composerToolbarGeometry(touchComposerControls(), isCompact(), props.labelSize);
  // Folding the controls closes the model picker, which no longer fits where it was.
  let folded = foldedControls(untracked(density));
  effect(() => {
    const next = foldedControls(density());
    if (next === folded) return;
    folded = next;
    m.setModelPickerOpen(false);
  });
  return (
    <BookTextProvider>
    <View
      class={cx("min-w-0 grow shrink flex-row items-center", !touchComposerControls() && "overflow-hidden")}
      style={{ gap: geometry().gap }}
      onLayout={(event) => availableWidth.set(event.bounds.size.width)}
      testID="agent-controls"
    >
      <ModelControl model={m} density={density()} availableWidth={availableWidth()} speed={speed()} labelSize={props.labelSize} />
      <If when={!compact()}>
        <If when={m.thinking()}>
          {(thinking) => (
            <ToolbarSelect
              options={effortOptions(thinking().model).map((option) => ({ value: option.id, label: option.label, description: option.description, descriptionBelow: true, icon: "brain" }))}
              value={thinking().value}
              onChange={m.selectEffort}
              onOpenChange={(open) => { if (!open) m.refocusOnClose?.(); }}
              minWidth={260}
              disabled={m.disabled()}
              accessibilityLabel={`Select thinking option (${thinking().label})`}
              testID="agent-thinking-selector"
              trigger={
                <ToolbarPill
                  icon="brain"
                  value={thinking().label}
                  iconOnly={!full()}
                  showCaret={full()}
                  labelSize={props.labelSize}
                  tooltip={getAgentControlHint("thinking")}
                  disabled={m.disabled()}
                />
              }
            />
          )}
        </If>
        <SpeedControl model={m} choice={speed()} labelled={full()} labelSize={props.labelSize} />
        <If when={householdChrome().codingTools && m.showMode()}>
          <ToolbarSelect
            options={permissionModes.map((mode) => ({ value: mode.id, label: mode.label, description: mode.description, descriptionBelow: true, icon: agentModeIcon(mode.id) }))}
            value={permissionModes.some((mode) => mode.id === m.permission().id) ? m.permission().id : null}
            onChange={m.selectMode}
            onOpenChange={(open) => { if (!open) m.refocusOnClose?.(); }}
            minWidth={260}
            disabled={m.disabled()}
            accessibilityLabel={`Select agent mode (${m.permission().label})`}
            testID="mode-control"
            trigger={
              <ToolbarPill
                icon={agentModeIcon(m.permission().id)}
                value={m.permission().label}
                iconOnly={density() === "tight"}
                showCaret={full()}
                labelSize={props.labelSize}
                tooltip={getAgentControlHint("mode")}
                disabled={m.disabled()}
              />
            }
          />
        </If>
      </If>
    </View>
    </BookTextProvider>
  );
}

/**
 * SpeedControl (speedSelection): the selection's speed tiers, slower first, each with its price
 * ratio. Choosing one remembers it for the standard model. Hidden for a model without tiers.
 */
function speedChoice(m: AgentControlsModel) {
  const models = m.models();
  const model = m.selectedModel();
  const base = baseModel(models, model);
  const options = modelSpeeds(models, model);
  const label = options.find((option) => option.id === model?.id)?.label;
  return base && model && label ? { base, model, options, label } : null;
}
export type SpeedChoice = NonNullable<ReturnType<typeof speedChoice>>;

function selectSpeed(m: AgentControlsModel, choice: SpeedChoice | null, id: string) {
  if (!choice || untracked(m.disabled) || !choice.options.some((option) => option.id === id)) return;
  rememberModelSpeed(choice.base, id);
  if (choice.model.id !== id) m.selectModel(resolveModelChoice({ ...choice.model, id }, untracked(m.models)));
}

function SpeedControl(props: { model: AgentControlsModel; choice: SpeedChoice | null; labelled: boolean; labelSize?: ToolbarLabelSize }) {
  const m = props.model;
  return (
    <If when={props.choice}>
      {(choice) => (
        <ToolbarSelect
          options={choice().options.map((option) => ({ value: option.id, label: option.label, description: option.description }))}
          value={choice().model.id}
          onChange={(id) => selectSpeed(m, untracked(choice), id)}
          onOpenChange={(open) => { if (!open) m.refocusOnClose?.(); }}
          minWidth={200}
          disabled={m.disabled()}
          accessibilityLabel={`Select model speed (${choice().label})`}
          testID="agent-speed-selector"
          trigger={<ToolbarPill icon="gauge" value={choice().label} iconOnly={!props.labelled} showCaret={props.labelled} labelSize={props.labelSize} disabled={m.disabled()} />}
        />
      )}
    </If>
  );
}

function ModelControl(props: { model: AgentControlsModel; density: ControlDensity; availableWidth: number; speed: SpeedChoice | null; labelSize?: ToolbarLabelSize }) {
  const m = props.model;
  const brand = () => modelProviderBrand(m.selectedModel()?.providerID);
  const input = computed(() =>
    buildPickerInput({
      agents: m.agents(),
      models: m.models(),
      providers: m.providers(),
      selected: m.selectedModel(),
      defaultModel: m.defaultModel(),
    }),
  );
  // A speed tier shows its standard model's name; the Speed control names the tier.
  const label = () => baseModel(m.models(), m.selectedModel())?.name ?? m.modelLabel();
  const selectModel = (model: CatalogModel) => {
    const ref = { providerID: model.providerID, id: model.id };
    m.selectModel(pickModelAtSpeed(untracked(m.models), ref, untracked(m.selectedModel), rememberedModelSpeed(ref)));
  };
  return (
    <If
      when={foldedControls(props.density)}
      else={<WideModelControl model={m} label={label()} input={input()} onSelectModel={selectModel} showCaret={props.density === "full"} labelSize={props.labelSize} />}
    >
      <CompactModelTrigger model={m} label={label()} icon={brand()} iconOnly={props.density === "iconOnly"} availableWidth={props.availableWidth} labelSize={props.labelSize} />
      <CompactAgentSettings
        model={m}
        label={label()}
        input={input()}
        speed={props.speed}
        onSelectModel={selectModel}
        onSelectSpeed={(id) => selectSpeed(m, props.speed, id)}
      />
    </If>
  );
}

function CompactModelTrigger(props: {
  model: AgentControlsModel;
  label: string;
  icon: ReturnType<typeof modelProviderBrand>;
  iconOnly: boolean;
  availableWidth: number;
  labelSize?: ToolbarLabelSize;
}) {
  const m = props.model;
  const width = signal(0);
  const thinking = () => m.thinking()?.label;
  return (
    <>
      <ToolbarPill
        icon={props.icon}
        value={props.label}
        thinking={!props.iconOnly && width() > 0 && width() < props.availableWidth ? thinking() : undefined}
        iconOnly={props.iconOnly}
        labelSize={props.labelSize}
        open={m.modelPickerOpen()}
        disabled={m.disabled()}
        accessibilityLabel={`Select model (${props.label})`}
        testID="combined-model-selector"
        onPress={() => m.setModelPickerOpen(!untracked(m.modelPickerOpen))}
      />
      <If when={!props.iconOnly && thinking()}>
        <Each of={[`${props.label}\n${thinking()}`]}>
          {() => (
            <View
              class="invisible absolute left-0 top-0 flex-row"
              style={{
                paddingLeft: TOOLBAR_LABEL_PADDING + composerToolbarGeometry(touchComposerControls(), isCompact(), props.labelSize).glyph + TOOLBAR_PILL_GAP,
                paddingRight: TOOLBAR_LABEL_PADDING,
                gap: TOOLBAR_PILL_GAP,
                pointerEvents: "none",
              }}
              accessibilityElementsHidden
              onLayout={(event) => width.set(event.bounds.size.width)}
            >
              <UiText {...toolbarLabelProps(props.labelSize)}>{props.label}</UiText>
              <UiText {...toolbarLabelProps(props.labelSize)}>{thinking()}</UiText>
            </View>
          )}
        </Each>
      </If>
    </>
  );
}

/** The Popover's offset from its anchor and margin from the window's edge (ui/controls/popover.tsx). */
const PICKER_OFFSET = 4;
const PICKER_MARGIN = 8;

function WideModelControl(props: {
  model: AgentControlsModel;
  label: string;
  input: ReturnType<typeof buildPickerInput>;
  onSelectModel: (model: CatalogModel) => void;
  showCaret: boolean;
  labelSize?: ToolbarLabelSize;
}) {
  const m = props.model;
  // The room above the chip (the popover's side, its offset and margin), measured as it opens and as the window
  // resizes: the picker grows to its longer list within it and scrolls only past it.
  const insets = safeAreaInsets();
  let chip: ViewRef | undefined;
  const chipRect = signal<{ x: number; y: number; width: number; height: number } | undefined>(undefined);
  const measureChip = () =>
    void chip?.measure().then((measured) => {
      if (measured) chipRect.set({ x: measured.pagePosition.x, y: measured.pagePosition.y, width: measured.bounds.size.width, height: measured.bounds.size.height });
    });
  effect(() => {
    void windowSize();
    if (m.modelPickerOpen()) untracked(measureChip);
  });
  const room = () => {
    const rect = chipRect();
    return rect ? roomOnSide(rect, "top", PICKER_OFFSET, PICKER_MARGIN, windowSize(), insets()) : undefined;
  };
  const rail = signal(MODEL_PICKER_RAIL_WIDTH);
  const setRail = (width: number) => {
    if (width !== untracked(rail)) rail.set(width);
  };
  const size = () => modelPickerSize(props.input, room(), rail());
  const searchActive = signal(false);
  let cancelSearch: (() => void) | undefined;
  useOverlayKeys(m.modelPickerOpen);
  // Escape is held back while the search has text: the picker clears the search on Escape
  // and closes on the next one. The model browser sits on surface0 with the list border (combobox
  // desktopContainer).
  return (
    <Popover
      open={m.modelPickerOpen()}
      onOpenChange={(open) => {
        m.setModelPickerOpen(open);
        if (!open) m.refocusOnClose?.();
      }}
      closeOnEscape={!searchActive()}
      onCancel={() => {
        if (untracked(searchActive)) cancelSearch?.();
      }}
      placement="top"
      align="start"
      class="bg-surface0 border-border"
      testID="model-picker-popover"
      trigger={
        <ToolbarPill
          icon={modelProviderBrand(m.selectedModel()?.providerID)}
          value={props.label}
          showCaret={props.showCaret}
          labelSize={props.labelSize}
          accessibilityLabel={`Select model (${props.label})`}
          tooltip={getAgentControlHint("model")}
          open={m.modelPickerOpen()}
          disabled={m.disabled()}
          ref={(node) => {
            chip = node;
            measureChip();
          }}
          testID="combined-model-selector"
        />
      }
    >
      <View style={{ width: size().width, height: size().height }}>
        <ModelPickerBody
          input={props.input}
          loading={m.loading()}
          error={m.error()}
          onRetry={m.retryCatalog}
          onSelectModel={(model) => {
            m.setModelPickerOpen(false);
            m.refocusOnClose?.();
            props.onSelectModel(model);
          }}
          onSelectAgent={(id) => {
            m.setModelPickerOpen(false);
            m.refocusOnClose?.();
            m.selectAgent(id);
          }}
          onRailWidth={setRail}
          onSearchActive={(active) => searchActive.set(active)}
          bindSearchCancel={(cancel) => {
            cancelSearch = cancel;
            cleanup(() => {
              if (cancelSearch === cancel) cancelSearch = undefined;
              searchActive.set(false);
            });
          }}
        />
      </View>
    </Popover>
  );
}
