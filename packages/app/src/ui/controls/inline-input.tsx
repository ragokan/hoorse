import { type AutoCapitalize, effect, keymap, signal, split, View } from "nsh";
import { Input, type InputProps } from "nsh/base";
import { focusScopeHold } from "../../app/actions/registry";
import { weightClass } from "../design/weights";
import { Icon } from "../icons/Icon";
import { lineHeight, scopedInputWeightClass, textSize, type TextSize } from "../text";
import { cx } from "./shared";

export interface BareInputProps extends Omit<InputProps, "class"> {
  /** The caller's box and typography (after the bare defaults). */
  class?: string;
  /** Text size step (default `base`). */
  size?: TextSize;
  /**
   * Escape while it has the focus and no input method is composing. An NSH input keeps its keys, so this
   * binds `escape` (`keymap`, `when: "always"`, `overFocused`) while the input is focused.
   */
  onEscape?: () => void;
}


/**
 * The look of a bare text field: no box, `foreground` text at a ramp size, `foreground-muted` placeholder. NSH's
 * `Command` draws nothing of its own, so its search field takes this as `searchClass`: without it the text is the
 * platform's default colour, near-black on the dark themes. Tracked: read it in JSX.
 */
export function bareInputClass(size: TextSize = "base"): string {
  return cx("m-0 border-0 bg-transparent p-0 text-foreground placeholder:text-foreground-muted", textSize[size], scopedInputWeightClass());
}

/**
 * Calls `onEscape()` on Escape while `active()` and no input method is `composing()`. An NSH input keeps its keys, so
 * this binds `escape` (`keymap`, `when: "always"`, `overFocused`) for as long as the field is active.
 */
export function bindFieldEscape(onEscape: () => (() => void) | undefined, active: () => boolean, composing: () => boolean): void {
  effect(() => {
    const handler = onEscape();
    if (!handler || !active() || composing()) return;
    return keymap.bind("escape", () => handler(), { when: "always", overFocused: true });
  });
}

/**
 * The autocorrect and autocapitalization of an input whose source sets neither (its `EditingTextInput`, which
 * passes props straight to React Native's TextInput). On iOS (iPhone and iPad) and Android they are sentences and
 * autocorrect on, set here rather than left to the platform default; on the Mac and the web none and off, as before.
 */
export function editingTextEntry(native: boolean): { autoCapitalize: AutoCapitalize; autoCorrect: boolean } {
  return native ? { autoCapitalize: "sentences", autoCorrect: true } : { autoCapitalize: "none", autoCorrect: false };
}

/** `spellCheck` of a field that takes prose: misspelled words underlined on the Mac and the web. A phone's system decides. */
export function proseSpellCheck(native: boolean): true | undefined {
  return native ? undefined : true;
}

/**
 * A text input with no chrome, for a caller's own style: no border, padding, margin or fill, `foreground` text at
 * a ramp size, `foreground-muted` placeholder. Its autocorrect and autocapitalization default to off and none, the
 * values search and command inputs want. A caller whose input should set neither
 * spreads `editingTextEntry(isNative)` instead. Every `nsh/base` Input prop passes through (`value`,
 * `defaultValue`, `multiline`, `readonly`, `autoFocus`, `selectTextOnFocus`, `submitBehavior`, `onChange`,
 * `onSubmit`, `ref`, ...).
 */
export function BareInput(props: BareInputProps) {
  const [own, rest] = split(props, ["class", "style", "size", "onEscape", "onFocus", "onBlur", "onCompositionChange"]);
  const focused = signal(false);
  const composing = signal(false);
  bindFieldEscape(() => own.onEscape, focused, composing);
  const typing = focusScopeHold("editable");
  return (
    <Input
      autoCorrect={false}
      autoCapitalize="none"
      {...rest}
      class={cx(bareInputClass(own.size), own.class)}
      style={own.style}
      onFocus={() => {
        focused.set(true);
        typing.focus();
        // After the typing hold, so a caller's own scope (`focusScopeHold`) is the newer one.
        own.onFocus?.();
      }}
      onBlur={() => {
        focused.set(false);
        composing.set(false);
        typing.blur();
        own.onBlur?.();
      }}
      onCompositionChange={(e) => {
        composing.set(e.composing);
        own.onCompositionChange?.(e);
      }}
    />
  );
}

/** How an inline edit was committed: Enter keeps the focus a keyboard user had; a blur means it moved. */
export type InlineCommitVia = "enter" | "blur";

export interface InlineTextFieldProps {
  /** The text it starts from, selected. */
  initialValue: string;
  /** Exactly once: Enter (`"enter"`) or the focus leaving after it came (`"blur"`). */
  onCommit: (text: string, via: InlineCommitVia) => void;
  /** Exactly once, instead of `onCommit`: Escape (not while an input method composes). */
  onCancel: () => void;
  accessibilityLabel: string;
  placeholder?: string;
  /** Holds the submitted text on screen, unchangeable, while the owner saves it. */
  readOnly?: boolean;
  testID?: string;
}

/**
 * Edits a title in place: a bare single-line input as big as the
 * slot it replaces (100 % of it), with a 1 pt `accent` outline 2 pt outside the box, radius sm, so
 * swapping it in for the text never moves the row. It takes the focus with its text selected; Enter and
 * blur commit, Escape cancels, one outcome only (Enter keeps the focus; the owner decides where it goes).
 * A blur before it first had the focus (a closing menu handing focus back) does not count.
 */
export function InlineTextField(props: InlineTextFieldProps) {
  let text = props.initialValue;
  let settled = false;
  let sawFocus = false;
  const settle = (outcome: () => void) => {
    if (settled) return;
    settled = true;
    outcome();
  };
  return (
    <BareInput
      defaultValue={props.initialValue}
      placeholder={props.placeholder}
      readonly={props.readOnly}
      autoFocus
      selectTextOnFocus
      submitBehavior="submit"
      accessibilityLabel={props.accessibilityLabel}
      testID={props.testID}
      class={cx("h-full w-full rounded-(--radius-legacy-2) outline outline-1 outline-offset-2 outline-accent", weightClass("normal"))}
      onFocus={() => {
        sawFocus = true;
      }}
      onChange={(e) => {
        text = e.value;
      }}
      onSubmit={(e) => {
        text = e.text;
        settle(() => props.onCommit(text, "enter"));
      }}
      onBlur={() => {
        if (sawFocus) settle(() => props.onCommit(text, "blur"));
      }}
      onEscape={() => settle(props.onCancel)}
    />
  );
}

export interface SearchInputProps extends Omit<BareInputProps, "size" | "multiline"> {
  /**
   * `inline` (default): a popover's search row under its header (`inlineSearchRow`:
   * row, gap 8, padding 12 × 8, a 1 pt `border` line below, a 14 pt muted glyph; the model picker's).
   * `sheet`: a dialog header's (`searchRow`: padding 24 sides, 12 below, a 16 pt glyph, no line).
   */
  variant?: "inline" | "sheet";
  rowTestID?: string;
}

const SEARCH_ROW: Record<NonNullable<SearchInputProps["variant"]>, string> = {
  inline: "flex-row items-center gap-2 border-b border-border px-3 py-2",
  sheet: "flex-row items-center gap-2 px-6 pb-3",
};

/**
 * A search input with no field chrome (the sheet and popover header search): a muted search glyph and a bare input, `base`,
 * 8 pt above and below the text, `foreground-muted` placeholder (default "Search"), no autocorrect or
 * capitals. Every `nsh/base` Input prop passes (`value`, `onChange`, `autoFocus`, `onSubmit`, `ref`, ...);
 * `onEscape` as `BareInput`'s. The bordered standalone box is `SearchField`.
 */
export function SearchInput(props: SearchInputProps) {
  const [own, rest] = split(props, ["variant", "rowTestID", "class", "placeholder", "accessibilityLabel"]);
  const variant = () => own.variant ?? "inline";
  return (
    <View class={SEARCH_ROW[variant()]} testID={own.rowTestID}>
      <Icon name="search" size={variant() === "sheet" ? 16 : 14} color="foreground-muted" />
      <BareInput
        {...rest}
        placeholder={own.placeholder ?? "Search"}
        accessibilityLabel={own.accessibilityLabel ?? own.placeholder ?? "Search"}
        class={cx("min-w-0 flex-1 py-2", lineHeight.base, own.class)}
      />
    </View>
  );
}