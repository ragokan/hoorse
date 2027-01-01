// Settings › Appearance: Theme, Fonts (sizes that commit on blur or Return), and a live preview in NSH's built-in
// code colors.
import { type JSX, linkedSignal, View } from "nsh";
import { isCompact, isNative } from "../../../app";
import {
  appearanceSettings,
  type AppearanceSettings,
  CHAT_WIDTH_CHOICES,
  codeFontChoice,
  codeFontOptions,
  CORNER_STYLES,
  DropdownTrigger,
  editingTextEntry,
  MAX_CODE_FONT_SIZE,
  MAX_CONTENT_FONT_SIZE,
  MAX_UI_BASE_FONT_SIZE,
  MAX_WORK_FONT_SIZE,
  Menu,
  MenuItem,
  MenuSeparator,
  MIN_CODE_FONT_SIZE,
  MIN_CONTENT_FONT_SIZE,
  MIN_UI_BASE_FONT_SIZE,
  MIN_WORK_FONT_SIZE,
  parseChatWidth,
  parseClampedFontSize,
  parseCornerStyle,
  parseTextWeightOffset,
  parseWorkWidthPercent,
  SegmentedControl,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  TextField,
  THEME_OPTIONS,
  type ThemePreference,
  UiText,
  WEIGHT_OFFSETS,
  uiFontChoice,
  uiFontOptions,
  updateAppearance,
  workWidth,
} from "../../../ui";
import { AppearancePreview, type PreviewOverrides } from "./appearance-preview";
import { SidebarNavSettingsSection } from "./sidebar-nav";

/** Draft (digits and a point or comma) → preview override, at the half point a commit rounds to; empty or invalid falls back to the committed value. */
export function sizeDraftToOverride(value: string): number | undefined {
  if (value.length === 0) return undefined;
  const parsed = Number.parseFloat(value.replace(",", "."));
  return Number.isFinite(parsed) ? Math.round(parsed * 2) / 2 : undefined;
}

export function themeLabel(value: ThemePreference): string {
  return THEME_OPTIONS.find((o) => o.name === value)?.label ?? value;
}

/**
 * The theme's leading mark, the same for every theme: a 16 pt disc of its page background in a faint
 * 1 pt ring, with a centred dot of its bright accent, so Dark's green reads on its dark disc and the Monokai themes stay yellow.
 */
function ThemeLeading(props: { theme: ThemePreference }) {
  const colors = () => THEME_OPTIONS.find((o) => o.name === props.theme)?.colors;
  return (
    <View
      class="size-4 items-center justify-center rounded-(--radius-round) border border-border-accent"
      style={{ backgroundColor: colors()?.surface0 ?? "transparent" }}
      testID={`theme-swatch-${props.theme}`}
    >
      <View class="size-1.5 rounded-(--radius-round)" style={{ backgroundColor: colors()?.accentBright ?? "transparent" }} testID={`theme-swatch-dot-${props.theme}`} />
    </View>
  );
}

function ThemeRow() {
  const value = () => appearanceSettings().theme;
  return (
    <SettingsRow label="Theme" stackOnCompact testID="appearance-theme-row">
      <Menu
        align="end"
        width={280}
        testID="appearance-theme-menu"
        trigger={
          <View accessibilityLabel={`Theme: ${themeLabel(value())}`} testID="appearance-theme-trigger">
            <DropdownTrigger label={themeLabel(value())} leading={<ThemeLeading theme={value()} />} />
          </View>
        }
      >
        <Each of={THEME_OPTIONS as (typeof THEME_OPTIONS)[number][]} key={(o) => o.name}>
          {(option, index) => (
            <>
              <If when={index() > 0 && THEME_OPTIONS[index() - 1]!.group !== option().group}>
                <MenuSeparator />
              </If>
              <MenuItem
                label={option().label}
                leading={<ThemeLeading theme={option().name} />}
                selected={value() === option().name}
                testID={`appearance-theme-option-${option().name}`}
                onSelect={() => updateAppearance({ theme: option().name })}
              />
            </>
          )}
        </Each>
      </Menu>
    </SettingsRow>
  );
}

/** A dropdown over named choices (fonts, corners, chat width); the trigger names the one in effect. */
function ChoiceRow(props: {
  title: string;
  hint: string;
  testID: string;
  options: () => readonly { id: string; label: string }[];
  value: () => string;
  onSelect: (id: string) => void;
}) {
  const label = () => props.options().find((o) => o.id === props.value())?.label ?? "";
  return (
    <SettingsRow label={props.title} hint={props.hint} stackOnCompact testID={`${props.testID}-row`}>
      <Menu
        align="end"
        width={280}
        testID={`${props.testID}-menu`}
        trigger={
          <View accessibilityLabel={`${props.title}: ${label()}`} testID={`${props.testID}-trigger`}>
            <DropdownTrigger label={label()} />
          </View>
        }
      >
        <Each of={props.options()} key={(o) => o.id}>
          {(option) => (
            <MenuItem
              label={option().label}
              selected={props.value() === option().id}
              testID={`${props.testID}-option-${option().id}`}
              onSelect={() => props.onSelect(option().id)}
            />
          )}
        </Each>
      </Menu>
    </SettingsRow>
  );
}

/**
 * A number field: 64 wide, right-aligned digits (half points: 14.5), the unit after ("px" unless `unit`); `whole` takes a
 * whole number, negative too (text after a point is dropped). It commits on blur or Return.
 */
function NumberRow(props: {
  title: string;
  hint: string;
  accessibilityLabel: string;
  draft: () => string;
  setDraft: (value: string) => void;
  onCommit: () => void;
  testID: string;
  unit?: string;
  whole?: boolean;
}) {
  const filter = (value: string) => {
    if (!props.whole) return value.replace(/,/g, ".").replace(/[^\d.]/g, "");
    const sign = /^[-−]/.test(value) ? "-" : "";
    return sign + value.replace(/[.,].*/, "").replace(/\D/g, "");
  };
  const type = (typed: string) => {
    const kept = filter(typed);
    // A draft that stays the same sends the field nothing, which would leave a refused character in it.
    if (kept !== typed && kept === props.draft()) {
      props.setDraft(typed);
      queueMicrotask(() => props.setDraft(kept));
    } else props.setDraft(kept);
  };
  return (
    <SettingsRow label={props.title} hint={props.hint} testID={`${props.testID}-row`}>
      <View class="flex-row items-center gap-2">
        <TextField
          {...editingTextEntry(isNative)}
          chrome="settings"
          value={props.draft()}
          keyboardType={props.whole ? "numbers-and-punctuation" : "decimal-pad"}
          selectTextOnFocus
          align="right"
          accessibilityLabel={props.accessibilityLabel}
          testID={props.testID}
          style={{ width: 64 }}
          onChange={type}
          onBlur={() => props.onCommit()}
          onSubmit={() => props.onCommit()}
        />
        <UiText size="base" color="foreground-muted">
          {props.unit ?? "px"}
        </UiText>
      </View>
    </SettingsRow>
  );
}

/** The Font weight steps, as the segmented control's options (`WEIGHT_OFFSETS`: the saved offset is one of these). */
const WEIGHT_OFFSET_OPTIONS = WEIGHT_OFFSETS.map((offset) => ({
  value: String(offset),
  label: offset > 0 ? `+${offset}` : offset < 0 ? `−${-offset}` : "0",
  testID: offset === 0 ? "appearance-weight-zero" : `appearance-weight-${offset < 0 ? "minus" : "plus"}${Math.abs(offset)}`,
}));

type SizeKey = "uiBaseFontSize" | "contentFontSize" | "codeFontSize" | "workFontSize";
const SIZE_BOUNDS: Record<SizeKey, { min: number; max: number }> = {
  uiBaseFontSize: { min: MIN_UI_BASE_FONT_SIZE, max: MAX_UI_BASE_FONT_SIZE },
  contentFontSize: { min: MIN_CONTENT_FONT_SIZE, max: MAX_CONTENT_FONT_SIZE },
  codeFontSize: { min: MIN_CODE_FONT_SIZE, max: MAX_CODE_FONT_SIZE },
  workFontSize: { min: MIN_WORK_FONT_SIZE, max: MAX_WORK_FONT_SIZE },
};

/** Commits a size draft: clamped, or the committed value back when it does not parse. */
export function commitSize(key: SizeKey, draft: string): number {
  const current = appearanceSettings()[key];
  const next = parseClampedFontSize(draft, SIZE_BOUNDS[key]) ?? current;
  if (next !== current) updateAppearance({ [key]: next } as Partial<AppearanceSettings>);
  return next;
}

export function AppearancePage(): JSX.Element {
  const settings = () => appearanceSettings();
  // Each size draft follows the committed value when it changes elsewhere (another window, a reset).
  const uiSize = linkedSignal(() => String(settings().uiBaseFontSize));
  const contentSize = linkedSignal(() => String(settings().contentFontSize));
  const codeSize = linkedSignal(() => String(settings().codeFontSize));
  const workSize = linkedSignal(() => String(settings().workFontSize));
  // The Work column width follows what is typed as soon as it is a number, so the column does not wait for Return.
  const workWidthDraft = linkedSignal(() => String(workWidth()));
  const setWorkWidthDraft = (value: string) => {
    workWidthDraft.set(value);
    const percent = parseWorkWidthPercent(value);
    if (percent !== null) updateAppearance({ workWidth: percent });
  };

  const overrides = (): PreviewOverrides => ({
    contentFontSize: sizeDraftToOverride(contentSize()),
    codeFontSize: sizeDraftToOverride(codeSize()),
  });

  return (
    <View testID="settings-appearance">
      <SettingsSection title="Theme">
        <SettingsCard>
          <ThemeRow />
          <ChoiceRow
            title="Corners"
            hint="How round panes, cards, buttons and the message box are"
            testID="appearance-corners"
            options={() => CORNER_STYLES}
            value={() => settings().corners}
            onSelect={(id) => updateAppearance({ corners: parseCornerStyle(id) })}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Fonts">
        <SettingsCard>
          {/* A font row shows only when its menu offers a font beyond Default. */}
          <If when={uiFontOptions().length > 1}>
            <ChoiceRow
              title="Interface font"
              hint="Used across the app"
              testID="appearance-ui-font"
              options={uiFontOptions}
              value={uiFontChoice}
              onSelect={(id) => updateAppearance({ uiFont: id })}
            />
          </If>
          <If when={codeFontOptions().length > 1}>
            <ChoiceRow
              title="Code font"
              hint="Used in code, diffs, and command output"
              testID="appearance-code-font"
              options={codeFontOptions}
              value={codeFontChoice}
              onSelect={(id) => updateAppearance({ codeFont: id })}
            />
          </If>
          <NumberRow
            title="Interface size"
            hint="Used for navigation, controls, and labels"
            accessibilityLabel="Interface font size"
            draft={() => uiSize()}
            setDraft={(v) => uiSize.set(v)}
            onCommit={() => uiSize.set(String(commitSize("uiBaseFontSize", uiSize())))}
            testID="appearance-ui-size"
          />
          <NumberRow
            title="Content size"
            hint="Used for chat text and rendered Markdown"
            accessibilityLabel="Content font size"
            draft={() => contentSize()}
            setDraft={(v) => contentSize.set(v)}
            onCommit={() => contentSize.set(String(commitSize("contentFontSize", contentSize())))}
            testID="appearance-content-size"
          />
          <NumberRow
            title="Code size"
            hint="Used for code, diffs, and command output"
            accessibilityLabel="Code font size"
            draft={() => codeSize()}
            setDraft={(v) => codeSize.set(v)}
            onCommit={() => codeSize.set(String(commitSize("codeFontSize", codeSize())))}
            testID="appearance-code-size"
          />
          <NumberRow
            title="Work card size"
            hint="Used for the Work card: needs, links and repositories"
            accessibilityLabel="Work card font size"
            draft={() => workSize()}
            setDraft={(v) => workSize.set(v)}
            onCommit={() => workSize.set(String(commitSize("workFontSize", workSize())))}
            testID="appearance-work-size"
          />
          <SettingsRow label="Font weight" hint="Lighter or heavier text on this device; code is unchanged" stackOnCompact testID="appearance-weight-row">
            <SegmentedControl
              size="sm"
              testID="appearance-weight"
              options={WEIGHT_OFFSET_OPTIONS}
              value={String(settings().textWeightOffset)}
              onChange={(value) => updateAppearance({ textWeightOffset: parseTextWeightOffset(value) ?? 0 })}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      {/* Phones are compact: the chat column is the screen width, so the width choice only matters on wide layouts. */}
      <If when={!isCompact()}>
        <SettingsSection title="Layout">
          <SettingsCard>
            <ChoiceRow
              title="Chat width"
              hint="Width of the chat column on this device"
              testID="appearance-chat-width"
              options={() => CHAT_WIDTH_CHOICES}
              value={() => appearanceSettings().chatWidth}
              onSelect={(id) => updateAppearance({ chatWidth: parseChatWidth(id) })}
            />
            <NumberRow
              title="Work column width"
              hint="Extra width over Standard's 240 pt, −17 to 100; 0 is Standard"
              accessibilityLabel="Work column width, percent over Standard"
              draft={() => workWidthDraft()}
              setDraft={setWorkWidthDraft}
              onCommit={() => workWidthDraft.set(String(workWidth()))}
              testID="appearance-work-width"
              unit="%"
              whole
            />
          </SettingsCard>
        </SettingsSection>
      </If>
      <SidebarNavSettingsSection />
      <SettingsSection title="Preview">
        <AppearancePreview overrides={overrides()} />
      </SettingsSection>
    </View>
  );
}
