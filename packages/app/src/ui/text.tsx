// Typography helpers. Sizes follow Settings › Interface size through the `text-size-*` number tokens,
// so never use Tailwind's fixed `text-sm` / `text-base`.

import { type AccessibilityRole, context, Text as NshText, type JSX, type StyleProp, type TextStyle, type Tokens } from "nsh";
import { isMacOS, touchPrimaryPointer } from "../app/platform/form-factor";
import { codeFontStyle, codeFontWeight, fontSizes } from "./appearance/store";
import { UI_STEPS, type UiStep } from "./appearance/theme";

/** The UI ramp steps plus `content` (chat text) and `code`. */
export type TextSize = "2xs" | "xs" | "meta" | "sm" | "note" | "picker" | "compact" | "base" | "lg" | "xl" | "2xl" | "3xl" | "4xl" | "content" | "code";

/** `text-(length:--text-size-<step>)`: a size class that follows the appearance settings. */
export const textSize: Record<TextSize, string> = {
  "2xs": "text-(length:--text-size-2xs)",
  xs: "text-(length:--text-size-xs)",
  meta: "text-(length:--text-size-meta)",
  sm: "text-(length:--text-size-sm)",
  note: "text-(length:--text-size-note)",
  picker: "text-(length:--text-size-picker)",
  compact: "text-(length:--text-size-compact)",
  base: "text-(length:--text-size-base)",
  lg: "text-(length:--text-size-lg)",
  xl: "text-(length:--text-size-xl)",
  "2xl": "text-(length:--text-size-2xl)",
  "3xl": "text-(length:--text-size-3xl)",
  "4xl": "text-(length:--text-size-4xl)",
  content: "text-(length:--text-size-content)",
  code: "text-(length:--text-size-code)",
};

/** A line height: a UI step's (`ui` 1.4), its `tight-` one (1.25, dense one-line rows), or the chat, bubble and code text's. */
export type Leading = UiStep | `tight-${UiStep}` | "content" | "bubble" | "code";

/** `leading-(--line-height-<leading>)`: `LINE_HEIGHT_RATIO` of the size, so a line grows with its text (`buildThemeTokens`). */
export const lineHeight = Object.fromEntries(
  [...UI_STEPS.flatMap((step) => [step, `tight-${step}`]), "content", "bubble", "code"].map((key) => [key, `leading-(--line-height-${key})`]),
) as Record<Leading, string>;

/** Theme tokens that are colors (every token but sizes and font families). */
export type ColorToken = {
  [K in keyof Tokens]: Tokens[K] extends string ? (K extends `font-${string}` ? never : K) : never;
}[keyof Tokens];

/** The weights (`nsh.json` `tailwind.fontWeight`: normal 400, book 500, medium 550, semibold 600, bold 650, extrabold 700). */
export type TextWeight = "normal" | "book" | "medium" | "semibold" | "bold" | "extrabold";

/**
 * The mockup's weights as the nearest weight token: 400 and its 450 (a done to-do's verb) are `normal`; 500 (a tool
 * row's verb) and 550 (labels, buttons, pills, the selected row) are `medium`, which draws 550; 600 and 620 (the
 * phone's title) are `semibold`; 650 (strong text, headings, a primary button) and 700 are `bold`, which draws 650.
 */
export const MOCKUP_WEIGHT = { 400: "normal", 450: "normal", 500: "medium", 550: "medium", 600: "semibold", 620: "semibold", 650: "bold" } as const satisfies Record<number, TextWeight>;

/**
 * Letter spacing, in em of the text's size: `snug` −0.005em (the Mac's header title), `tight` −0.01em (titles and
 * headings), `wide` 0.08em (uppercase section labels). The style takes points: `size × em`.
 */
export const TRACKING = { snug: -0.005, tight: -0.01, wide: 0.08 } as const;
export type TextTracking = keyof typeof TRACKING;

const WEIGHT_CLASS: Record<TextWeight, string> = {
  normal: "font-normal",
  book: "font-book",
  medium: "font-medium",
  semibold: "font-semibold",
  bold: "font-bold",
  extrabold: "font-extrabold",
};

/** The stream's chat body weight class (`book`, 500): the Markdown paragraphs' root weight. */
export const CHAT_BODY_WEIGHT_CLASS = WEIGHT_CLASS.book;

/**
 * The composer's text, placeholder and layout-copy weight class: the chat body's token (`CHAT_BODY_WEIGHT_CLASS`),
 * except on the native Mac. NSH draws an Input in an AppKit text view, which keeps the system's font smoothing while
 * the app's own text inherits `antialiased` (`AppearanceProvider`); at 500 the smoothed glyphs carry about a quarter
 * more ink than the chat paragraph, and regular (400) draws as heavy there. Delete the Mac branch once NSH applies
 * `fontSmoothing` to Input (#6252; `nsh-platform-macos/src/text_input.rs:4134` never reads it, `text.rs:4052`
 * draws Text with it).
 */
export const COMPOSER_TEXT_WEIGHT_CLASS = isMacOS ? WEIGHT_CLASS.normal : CHAT_BODY_WEIGHT_CLASS;

/** The stream's lift per weight: regular text to the book (500) reading weight, then a step (50) up. */
const NEXT_WEIGHT: Record<TextWeight, TextWeight> = {
  normal: "book",
  book: "medium",
  medium: "semibold",
  semibold: "bold",
  bold: "extrabold",
  extrabold: "extrabold",
};

const HeavierTextContext = context<boolean>(false);

/**
 * Asks the texts inside to draw heavier: regular text (400) at the book reading weight (500), and a weight a text
 * set itself a step heavier (book 500 -> medium 550, bold 650 -> extrabold 700). The session stream asks, so its
 * chat, tool rows and cards read bolder without the rest of the app moving. Code (`mono`) keeps its regular
 * weight: the mono faces snap a step up to bold.
 */
export function HeavierTextProvider(props: { children?: JSX.Element }) {
  return <HeavierTextContext.Provider value>{props.children}</HeavierTextContext.Provider>;
}

/** Whether the surrounding container asks for the heavier stream weight (`HeavierTextProvider`). Read it in a component's body. */
export function heavierText(): boolean {
  return HeavierTextContext();
}

const BookTextContext = context<boolean>(false);

/**
 * Asks the texts inside to draw regular text (400) at the book reading weight (500), and nothing else: a weight a text
 * set itself (550 labels, 600 headings, 650 strong text) stays, and so does every control label (buttons, menus,
 * segmented controls), set or not. The settings-like views (Choose host,
 * Add project, Usage, Hosts, Settings, Machine, Automations, History), the composer's model and agent labels, the
 * side panel's tab labels and the Files panel ask, so their reading text matches the chat's
 * 500 without the rest of the app moving; the shared tab label carries no `control` flag so the side panel's
 * wrappers can lift it, and unwrapped `Tabs` keep 400. Code (`mono`) keeps its regular weight, as under `HeavierTextProvider`.
 */
export function BookTextProvider(props: { children?: JSX.Element }) {
  return <BookTextContext.Provider value>{props.children}</BookTextContext.Provider>;
}

/** Whether the surrounding container asks for regular text at the book weight (`BookTextProvider`). Read it in a component's body. */
export function bookText(): boolean {
  return BookTextContext();
}

/**
 * The weight class an input inside `BookTextProvider` takes: the composer's (`COMPOSER_TEXT_WEIGHT_CLASS`), 400 on
 * the native Mac (NSH #6252) and book (500) elsewhere; empty outside, so the input keeps its own weight.
 */
export function scopedInputWeightClass(): string {
  return bookText() ? COMPOSER_TEXT_WEIGHT_CLASS : "";
}

/**
 * The code look as a text style with its weight always set: the code face's own weight, else regular (400), so a lifted
 * weight around it (the stream's `HeavierTextProvider`, a bold paragraph) never reaches the code. Tracked: read it in JSX.
 */
export function codeTextStyle(): { fontFamily: string; fontWeight: `${number}` } {
  const face = codeFontStyle();
  return { fontFamily: face.fontFamily, fontWeight: face.fontWeight ?? "400" };
}

export interface UiTextProps {
  /** Size step (default `base`). */
  size?: TextSize;
  /** Color token (default `foreground`). */
  color?: ColorToken;
  weight?: TextWeight;
  /** Letter spacing (`TRACKING`, in em of the size); none by default. */
  tracking?: TextTracking;
  /** `font-mono` (the code face), regular like the mockup's, in the stream too; a `weight` asks for bolder (`codeFontWeight`). */
  mono?: boolean;
  /** A control's label (a button, tab, chip, pill, menu row): it keeps its weight inside the stream (`HeavierTextProvider`). */
  control?: boolean;
  /** A line height that follows the text size (`Leading`; `LINE_HEIGHT_RATIO`). */
  leading?: Leading;
  /** The most lines shown, cut with an ellipsis (style `numberOfLines`). */
  numberOfLines?: number;
  /**
   * Where `numberOfLines` cuts the text (RN's `ellipsizeMode`): `tail` (default), `head` (a path keeps its end:
   * the project row's directory), `middle`, or `clip` (no ellipsis).
   */
  ellipsizeMode?: "head" | "middle" | "tail" | "clip";
  /** What it is for screen readers (`header`, `alert`, …). */
  role?: AccessibilityRole;
  /** Selectable and copyable (`userSelect: "text"`). */
  selectable?: boolean;
  /** What a screen reader says instead of the drawn text (a truncated line keeps its full text here). */
  accessibilityLabel?: string;
  /** Extra classes (layout, `group-hover:text-…`). */
  class?: string;
  style?: StyleProp<TextStyle>;
  testID?: string;
  children?: JSX.Element;
}

/** `ellipsizeMode` → NSH's `textOverflow`. */
const TEXT_OVERFLOW = { tail: "ellipsis", head: "ellipsis-start", middle: "ellipsis-middle", clip: "clip" } as const;

/** What a role sets: its size, weight, tracking and line height (the colour stays the call site's). */
export type TextRoleProps = Pick<UiTextProps, "size" | "weight" | "tracking" | "leading">;

/**
 * The mockup's named text roles, one place for the size, weight and tracking each takes on the Mac and on a touch
 * screen (a title is 15 / 650 on the Mac, 16 / 650 on the phone). Spread it on a text:
 * `<UiText {...textRole("title")}>`. `meta` ages, counts, footers, dividers; `title` a header's title; `question`
 * a question card's text; `placeholder` an input's hint (the input's own size); `picker` the composer's pickers;
 * `verb` a tool row's verb; `section` an uppercase section label (add `class="uppercase"`).
 */
const TEXT_ROLES = {
  meta: { pointer: { size: "meta" }, touch: { size: "meta" } },
  title: {
    pointer: { size: "base", weight: "bold", tracking: "snug" },
    touch: { size: "lg", weight: "bold", tracking: "tight" },
  },
  // Book (500), so the stream's step draws it at 550: the question leads its card a step over the choices (500), not bold.
  question: {
    pointer: { size: "base", weight: "book" },
    touch: { size: "base", weight: "book", leading: "base" },
  },
  placeholder: { pointer: { size: "base" }, touch: { size: "base" } },
  picker: { pointer: { size: "picker" }, touch: { size: "picker" } },
  verb: { pointer: { size: "compact", weight: "medium" }, touch: { size: "compact", weight: "medium" } },
  section: {
    pointer: { size: "xs", weight: "semibold", tracking: "wide" },
    touch: { size: "xs", weight: "semibold", tracking: "wide" },
  },
} as const satisfies Record<string, Record<"pointer" | "touch", TextRoleProps>>;

export type TextRole = keyof typeof TEXT_ROLES;

/** A role's props on this device's input (or the given one). */
export function textRole(role: TextRole, input: "pointer" | "touch" = touchPrimaryPointer ? "touch" : "pointer"): TextRoleProps {
  return TEXT_ROLES[role][input];
}

/** Composes the classes of a text: size, color, weight, face, line height. In the session stream (`HeavierTextProvider`) the weight lifts one step, but not code's or a control's; under `BookTextProvider` regular text (no weight, or 400) draws at the book weight (500) and set weights stay. */
export function textClass(
  props: Omit<UiTextProps, "children" | "style" | "numberOfLines" | "ellipsizeMode" | "role" | "selectable" | "testID" | "tracking">,
): string {
  let weight = props.weight;
  if (heavierText() && !props.mono && !props.control) weight = NEXT_WEIGHT[weight ?? "normal"];
  else if (bookText() && !props.mono && !props.control && (weight === undefined || weight === "normal")) weight = "book";
  const parts = [textSize[props.size ?? "base"], `text-${props.color ?? "foreground"}`, WEIGHT_CLASS[weight ?? "normal"]];
  if (props.mono) parts.push("font-mono");
  if (props.leading) parts.push(lineHeight[props.leading]);
  if (props.class) parts.push(props.class);
  return parts.join(" ");
}

function monoWeight(weight: TextWeight | undefined): TextStyle | undefined {
  const w = codeFontWeight(weight);
  return w === undefined ? undefined : { fontWeight: w };
}

/** A text in the UI face, sized by the appearance ramp. */
export function UiText(props: UiTextProps) {
  return (
    <NshText
      class={textClass(props)}
      style={[
        props.mono ? monoWeight(props.weight) : undefined,
        props.tracking ? { letterSpacing: fontSizes()[props.size ?? "base"] * TRACKING[props.tracking] } : undefined,
        props.numberOfLines ? { numberOfLines: props.numberOfLines, textOverflow: TEXT_OVERFLOW[props.ellipsizeMode ?? "tail"] } : undefined,
        props.selectable ? { userSelect: "text" } : undefined,
        props.style,
      ]}
      role={props.role}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
    >
      {props.children}
    </NshText>
  );
}