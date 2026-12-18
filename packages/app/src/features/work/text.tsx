// The Work card's type scale: every text in it is a step of the card's own ladder (`workFontSizes`, from Settings ›
// Appearance › Work card size), not of the shared `text-size-*` tokens, so the card moves without the rest of the app.
import { View, type JSX } from "nsh";
import { TooltipContent, TOOLTIP_DELAY, UiText, type UiTextProps, workFontSizes } from "../../ui";
import type { WorkFontSizes } from "../../ui/appearance/theme";

/** Tabular figures: counts and numbers keep their width as they change. */
export const TABULAR = { fontVariant: ["tabular-nums" as const] };

/** The steps the card draws (`WorkFontSizes`): its rows ask for these, never the shared ramp's other steps. */
export type WorkTextSize = keyof WorkFontSizes;

/**
 * `UiText` at the card's size for `size` (default `base`) and reading weight (`book`, 400) unless a row sets its own.
 * Mono text keeps the code face's weight, so its default stays unset for `UiText` to route to `monoWeight`.
 */
export function WorkText(props: Omit<UiTextProps, "size"> & { size?: WorkTextSize }) {
  return (
    <UiText
      {...props}
      weight={props.weight ?? (props.mono ? undefined : "book")}
      style={[{ fontSize: workFontSizes()[props.size ?? "base"] }, props.style]}
    />
  );
}

/**
 * The Work card's line rule: a primary line (a need's title, a task, a repository row) at `sm` on a pointer and `base` on
 * touch; a secondary line at `xs` and `sm`. The Board draws its lines with it, so the Work card size moves both
 * (docs/board.md). `touch` is the card's: its sheet, or `controlSizing() === "touch"`.
 */
export function workLineSize(line: "primary" | "secondary", touch: boolean): WorkTextSize {
  if (line === "primary") return touch ? "base" : "sm";
  return touch ? "sm" : "xs";
}

/** A Work card row text's desktop tooltip: the full text, wrapped at 320 pt, at the card's size, after the row delay. */
export function WorkTooltip(props: { label: string; size?: WorkTextSize; mono?: boolean; maxWidth?: number; testID?: string }): JSX.Element {
  return (
    <TooltipContent delay={TOOLTIP_DELAY.row} maxWidth={props.maxWidth ?? 320}>
      <View class="flex-col" testID={props.testID}>
        <WorkText size={props.size ?? "sm"} color="foreground" mono={props.mono} weight="normal">
          {props.label}
        </WorkText>
      </View>
    </TooltipContent>
  );
}
