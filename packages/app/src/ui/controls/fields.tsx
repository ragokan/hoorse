import { type AutoCapitalize, type Edges, type InputRef, type JSX, type KeyboardType, signal, type StyleProp, token, View, type ViewStyle } from "nsh";
import { focusScopeHold } from "../../app/actions/registry";
import { isNative } from "../../app/platform/form-factor";
import { codeFontStyle, codeFontWeight } from "../appearance/store";
import { Input, type InputProps } from "nsh/base";
import { Icon } from "../icons/Icon";
import { lineHeight, scopedInputWeightClass, textSize, UiText } from "../text";
import { CONTROL_HEIGHTS, cx } from "./shared";
import { clearButtonHitSlop, floorSlop, verticalHitSlop } from "./hit-slop";
import { bindFieldEscape, proseSpellCheck } from "./inline-input";
import { controlSizing, type ControlSizing } from "../mobile/sizing";

export type FieldSize = "xs" | "sm" | "md";

/** Field chrome per size (`fieldControlXs/Sm/Md`): min height, padding-x, radius; text `sm` / `base` / `base`. */
const CHROME: Record<FieldSize, string> = {
  xs: "min-h-[30px] px-2 rounded-(--radius-button-6)",
  sm: "min-h-8 px-3 rounded-(--radius-button-6)",
  md: "min-h-11 px-4 rounded-(--radius-button)",
};
const FIELD_HEIGHT: Record<FieldSize, number> = { xs: CONTROL_HEIGHTS.tight, sm: CONTROL_HEIGHTS.compact, md: CONTROL_HEIGHTS.field };
const FIELD_TEXT: Record<FieldSize, "sm" | "base"> = { xs: "sm", sm: "base", md: "base" };

/** `(height − lineHeight − 2) / 2`, from the current `round(size × 1.4)` line height. */
function fieldPaddingY(size: FieldSize): number {
  const lh = token(FIELD_TEXT[size] === "sm" ? "line-height-sm" : "line-height-base");
  return (FIELD_HEIGHT[size] - lh - 2) / 2;
}

/**
 * The field states (`controlRest/Hover/Active/Disabled`): no ring at rest (the mockup's `.other` is its fill alone), the
 * fill's next step on hover, and the 2 px accent ring offset 1 while focused. The 1 px border stays transparent, so
 * the box keeps its size.
 */
const FIELD_STATES = "border border-transparent hover:bg-surface3 focus-within:outline-2 focus-within:outline-accent focus-within:outline-offset-1";

/**
 * The box a `TextField` draws. `field` (default): sized by `size`, with the hover and
 * focus states. The rest are plain `TextInput` boxes, `base` text, no hover or focus states:
 * `settings`: Appearance's font family and size inputs (min 36, padding 12 × 8, radius 6, `surface2`, no ring).
 * `sheet`: the add host dialog's inputs (padding 16 × 12, radius 8, `surface2`, no ring).
 * `rename`: the standard input in the rename dialog (also the
 *   commit dialog's): padding 12, radius 6, 1 pt `border`, `surface0`, and while focused the 2 pt `accent` ring
 *   2 pt outside (`controlFocusRingColor` on the app's `*:focus-visible` outline, which a text input always shows).
 */
export type TextFieldChrome = "field" | "settings" | "sheet" | "rename";

const PLAIN_CHROME: Record<Exclude<TextFieldChrome, "field">, string> = {
  settings: "min-h-9 rounded-(--radius-button-6) border border-transparent bg-surface2 px-3 py-2",
  sheet: "rounded-(--radius-button) border border-transparent bg-surface2 px-4 py-3",
  rename: "rounded-(--radius-button-6) border border-border bg-surface0 p-3 focus-within:outline-2 focus-within:outline-accent focus-within:outline-offset-2",
};

/** The settings box's minimum height (min-h-9) and the inset from its edge to the input's line (py-2 padding and border, with rounding). */
const SETTINGS_FIELD_HEIGHT = 36;
const SETTINGS_FIELD_INSET = 10;

/** The settings input's press slop: the inset to the box edge plus the floor lift, so the box and its slop together reach 44 on touch; none on a pointer. */
export function settingsFieldHitSlop(sizing: ControlSizing = controlSizing()): Partial<Edges> | undefined {
  if (sizing !== "touch") return undefined;
  const slop = SETTINGS_FIELD_INSET + floorSlop(SETTINGS_FIELD_HEIGHT, sizing);
  return { top: slop, bottom: slop };
}

const TEXT_ALIGN = { left: "text-left", right: "text-right" } as const;

export interface TextFieldProps {
  /** The box's test id. A press on the box focuses the input (the press area). */
  boxTestID?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  onSubmit?: (value: string) => void;
  /**
   * What return does: `"blurAndSubmit"` (one line's default: reports `onSubmit` and leaves the field),
   * `"submit"` (reports it and keeps the focus: find bars), `"newline"` (a multiline field's default).
   */
  submitBehavior?: InputProps["submitBehavior"];
  /** The software keyboard's return key label (`returnKeyType`: `"next"` between form fields, `"done"` on the last). */
  returnKeyType?: InputProps["returnKeyType"];
  /** The most characters it takes (`maxLength`). */
  maxLength?: number;
  placeholder?: string;
  size?: FieldSize;
  disabled?: boolean;
  masked?: boolean;
  autoFocus?: boolean;
  /** Several lines. */
  multiline?: boolean;
  /**
   * The code face: takes the code size and line height (`text-size-code`), as in the automation form's code fields.
   */
  mono?: boolean;
  /** Before the text (an icon). */
  leading?: JSX.Element;
  /** After the text (a button). */
  trailing?: JSX.Element;
  accessibilityLabel?: string;
  testID?: string;
  class?: string;
  /** The box (default `field`); see `TextFieldChrome`. `size` applies to `field` only. */
  chrome?: TextFieldChrome;
  /** The box's style, after the chrome (`maxWidth`, `flexGrow`). */
  style?: StyleProp<ViewStyle>;
  /** Where the text sits (default the input's, left); number fields such as the font size are `right`. */
  align?: "left" | "right";
  /** Selectable but not editable, at full opacity (`disabled` also dims it). */
  readonly?: boolean;
  /** Select all the text when it takes the focus (the scrollback field). */
  selectTextOnFocus?: boolean;
  /** The software keyboard's layout: `number-pad` for counts, `url` for addresses. */
  keyboardType?: KeyboardType;
  /** Default `none`. */
  autoCapitalize?: AutoCapitalize;
  /** Default off. */
  autoCorrect?: boolean;
  /** It lost the focus (commit on blur, as the scrollback field does). */
  onBlur?: () => void;
  /**
   * Escape while it has the focus and no input method is composing. An NSH input keeps its keys, so a dialog's
   * own Escape never reaches past a focused field; this binds `escape` (`when: "always"`, `overFocused`) for as
   * long as the field is focused, as `BareInput`'s does.
   */
  onEscape?: () => void;
}

/** The `Input`'s text-entry props: the caller's, else autocorrect off and capitals none. Several lines of prose the user can edit are spell checked. */
export function textEntryInputProps(
  props: Pick<TextFieldProps, "autoCorrect" | "autoCapitalize" | "multiline" | "mono" | "readonly" | "disabled">,
  native = isNative,
): { autoCorrect: boolean; autoCapitalize: AutoCapitalize; spellCheck?: boolean } {
  const prose = props.multiline && !props.mono && !props.readonly && !props.disabled;
  return { autoCorrect: props.autoCorrect ?? false, autoCapitalize: props.autoCapitalize ?? "none", spellCheck: prose ? proseSpellCheck(native) : undefined };
}

/**
 * `surface2` chrome sized like the field controls, the text
 * at `round(size × 1.4)` line height, no ring, `surface3` on hover, plus the 2 px
 * `accent` ring while focused; half opacity disabled; placeholder `foreground-muted`.
 * A tap anywhere in the box focuses the input.
 */
export function TextField(props: TextFieldProps) {
  let input: InputRef | undefined;
  const focused = signal(false);
  const composing = signal(false);
  bindFieldEscape(() => props.onEscape, focused, composing);
  const typing = focusScopeHold("editable");
  const size = () => props.size ?? "md";
  const text = () => FIELD_TEXT[size()];
  const plain = () => (props.chrome && props.chrome !== "field" ? PLAIN_CHROME[props.chrome] : undefined);
  const textClasses = () => {
    if (props.mono === true) return cx(textSize.code, lineHeight.code, "font-mono");
    // The plain boxes are RN TextInputs at `base` with the input's own line.
    return plain() ? cx(textSize.base, scopedInputWeightClass()) : cx(textSize[text()], lineHeight[text()], scopedInputWeightClass());
  };
  return (
    <View
      testID={props.boxTestID}
      // The press is the pointer's: Tab goes to the input itself.
      focusable={false}
      onPress={() => input?.focus()}
      hitSlop={plain() || props.multiline ? undefined : verticalHitSlop(FIELD_HEIGHT[size()])}
      class={cx(
        "flex-row items-center gap-2",
        plain() ?? cx("bg-surface2", CHROME[size()], FIELD_STATES),
        props.disabled && "opacity-50",
        props.multiline && "items-start",
        props.class,
      )}
      style={[
        {
          paddingVertical: plain() ? undefined : fieldPaddingY(size()),
          minHeight: props.multiline ? 88 : undefined,
        },
        props.style,
      ]}
    >
      {props.leading}
      <Input
        value={props.value}
        defaultValue={props.defaultValue}
        placeholder={props.placeholder}
        masked={props.masked}
        multiline={props.multiline}
        autoFocus={props.autoFocus}
        readonly={props.disabled || props.readonly}
        selectTextOnFocus={props.selectTextOnFocus}
        keyboardType={props.keyboardType}
        accessibilityLabel={props.accessibilityLabel ?? props.placeholder}
        testID={props.testID}
        hitSlop={props.chrome === "settings" ? settingsFieldHitSlop() : undefined}
        ref={(node) => {
          input = node;
        }}
        {...textEntryInputProps(props)}
        class={cx(
          "min-w-0 flex-1 p-0 text-foreground placeholder:text-foreground-muted",
          textClasses(),
          props.align && TEXT_ALIGN[props.align],
          props.multiline && "self-stretch",
        )}
        style={props.mono ? { fontWeight: codeFontWeight() ?? codeFontStyle().fontWeight } : undefined}
        onChange={(e) => props.onChange?.(e.value)}
        submitBehavior={props.submitBehavior}
        returnKeyType={props.returnKeyType}
        maxLength={props.maxLength}
        onSubmit={(e) => props.onSubmit?.(e.text)}
        onFocus={() => {
          focused.set(true);
          typing.focus();
        }}
        onBlur={() => {
          focused.set(false);
          composing.set(false);
          typing.blur();
          props.onBlur?.();
        }}
        onCompositionChange={props.onEscape ? (e) => composing.set(e.composing) : undefined}
      />
      {props.trailing}
    </View>
  );
}

export interface FormFieldProps {
  label: string;
  hint?: string;
  /** Replaces the hint, in `palette-red-300`. */
  error?: string | null;
  testID?: string;
  children?: JSX.Element;
}

/**
 * Label, control and hint: gap 8, the label `base` muted, the hint `sm` muted
 * at `round(sm × 1.4)`, an error `sm` red 300 on one line.
 */
export function FormField(props: FormFieldProps) {
  return (
    <View class="gap-2" testID={props.testID}>
      <UiText size="base" color="foreground-muted" class="min-w-0 shrink">
        {props.label}
      </UiText>
      {props.children}
      <If
        when={props.error}
        else={
          <If when={props.hint}>
            <UiText size="sm" color="foreground-muted" leading="sm" testID={props.testID ? `${props.testID}-hint` : undefined}>
              {props.hint}
            </UiText>
          </If>
        }
      >
        <UiText size="sm" color="palette-red-300" leading="sm" numberOfLines={1} testID={props.testID ? `${props.testID}-error` : undefined}>
          {props.error ?? ""}
        </UiText>
      </If>
    </View>
  );
}

export interface SearchFieldProps {
  /** The row's test id. A press on the row focuses the input (the press area). */
  boxTestID?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  clearAccessibilityLabel?: string;
  testID?: string;
  clearTestID?: string;
  /** The field's own input (`SearchFieldHandle`), for a caller that must release or take its focus rather than whichever input has focus. */
  ref?: (handle: SearchFieldHandle) => void;
  /** Takes the focus when it mounts. */
  autoFocus?: boolean;
  /** Escape while the input has the focus and no input method is composing (`TextField`'s, bound the same way). */
  onEscape?: () => void;
}

/** `SearchFieldHandle`: whether the field's input has the focus, taking it and releasing it. */
export interface SearchFieldHandle {
  isFocused(): boolean;
  focus(): void;
  blur(): void;
}

/** The clear cross (14 pt) and the gap before it (`gap-2`): the text keeps this far from the field's end while the cross shows. */
const CLEAR_CROSS_INSET = 14 + 8;

/** The search row's height: the 20 pt line, 6 pt above and below (`py-1.5`), and the 1 pt border. */
const SEARCH_FIELD_HEIGHT = 34;

/**
 * A `surface1` row with a 1 px `border`, radius 6, padding 6×12, max width 420,
 * a 14 pt muted search glyph and a clear cross once there is text; focused it turns `surface2`.
 * The cross is overlaid in the end padding, so typing never narrows the field; the text inset keeps it clear of the cross.
 * A tap anywhere on the row focuses the input.
 */
export function SearchField(props: SearchFieldProps) {
  let input: InputRef | undefined;
  let focused = false;
  const escapable = signal(false);
  const composing = signal(false);
  bindFieldEscape(() => props.onEscape, escapable, composing);
  const typing = focusScopeHold("editable");
  props.ref?.({ isFocused: () => focused, focus: () => input?.focus(), blur: () => input?.blur() });
  return (
    <View
      testID={props.boxTestID}
      focusable={false}
      onPress={() => input?.focus()}
      hitSlop={verticalHitSlop(SEARCH_FIELD_HEIGHT)}
      class="min-w-0 max-w-[420px] flex-1 flex-row items-center gap-2 rounded-(--radius-button-6) border border-border-over-page bg-surface1 px-3 py-1.5 focus-within:bg-surface2"
    >
      <Icon name="search" size={14} color="foreground-muted" />
      <Input
        value={props.value}
        placeholder={props.placeholder}
        accessibilityLabel={props.placeholder}
        testID={props.testID}
        style={props.value.length > 0 ? { paddingRight: CLEAR_CROSS_INSET } : undefined}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        autoFocus={props.autoFocus}
        class={cx("min-h-5 min-w-0 flex-1 p-0 text-foreground placeholder:text-foreground-muted", textSize.base, scopedInputWeightClass())}
        ref={(node) => {
          input = node;
        }}
        onFocus={() => {
          focused = true;
          escapable.set(true);
          typing.focus();
        }}
        onBlur={() => {
          focused = false;
          escapable.set(false);
          composing.set(false);
          typing.blur();
        }}
        onCompositionChange={(e) => composing.set(e.composing)}
        onChange={(e) => props.onChange(e.value)}
      />
      <If when={props.value.length > 0}>
        <View class="absolute inset-y-0 right-3 w-[14px] justify-center">
          <View
            role="button"
            accessibilityLabel={props.clearAccessibilityLabel ?? "Clear"}
            testID={props.clearTestID}
            hitSlop={clearButtonHitSlop(14, 8, 8)}
            class="rounded-(--radius-mark-2) active:opacity-70"
            onPress={() => props.onChange("")}
          >
            <Icon name="x" size={14} color="foreground-muted" />
          </View>
        </View>
      </If>
    </View>
  );
}