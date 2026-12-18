// The spec's Progress, Gauge and Stat: a goal's bar, a value's dial and a big-number tile. Pure models first (tests read
// them), the views after. The dial is NSH's Plot with two Arcs; the tile's trend line is the Chart's bare sparkline.
import { View, type JSX } from "nsh";
import { Arc, Plot } from "nsh/base/plot";
import { RADIUS, UiText, type ColorToken } from "../../ui";
import { renderChart } from "./chart";
import { numberOr, textOf } from "./state";

export type MeterTone = "default" | "success" | "warning" | "danger";
const FILLS: Record<MeterTone, { bg: string; arc: string }> = {
  default: { bg: "bg-status-running", arc: "fill-status-running" },
  success: { bg: "bg-status-success", arc: "fill-status-success" },
  warning: { bg: "bg-status-warning", arc: "fill-status-warning" },
  danger: { bg: "bg-status-danger", arc: "fill-status-danger" },
};

const toneOf = (value: unknown): MeterTone => (value === "success" || value === "warning" || value === "danger" ? value : "default");
const formatNumber = (value: number) => (Math.round(value * 100) / 100).toLocaleString("en-US");

/** How far along `value` is between `min` and `max`, from 0 to 1 (an empty or backwards range is 0). */
export function fractionOf(value: number, min: number, max: number): number {
  return max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
}

export interface MeterModel {
  fraction: number;
  label: string;
  /** What is written beside the bar or in the dial: the given `valueLabel`, else the percentage (progress) or the number (gauge). */
  text: string;
  tone: MeterTone;
}

export function progressModel(p: Readonly<Record<string, unknown>>): MeterModel {
  const fraction = fractionOf(numberOr(p.value, 0), 0, numberOr(p.max, 100));
  return { fraction, label: textOf(p.label), text: textOf(p.valueLabel) || `${Math.round(fraction * 100)}%`, tone: toneOf(p.tone) };
}

export function gaugeModel(p: Readonly<Record<string, unknown>>): MeterModel {
  const value = numberOr(p.value, 0);
  const fraction = fractionOf(value, numberOr(p.min, 0), numberOr(p.max, 100));
  return { fraction, label: textOf(p.label), text: textOf(p.valueLabel) || formatNumber(value), tone: toneOf(p.tone) };
}

export function ProgressBar(props: { model: MeterModel; testID?: string }): JSX.Element {
  const { model } = props;
  return (
    <View class="gap-1" testID={props.testID} accessibilityLabel={`${model.label} ${model.text}`.trim()}>
      <If when={model.label !== "" || model.text !== ""}>
        <View class="flex-row items-baseline justify-between gap-2">
          <UiText size="sm" color="foreground-muted" class="min-w-0 shrink" numberOfLines={1}>
            {model.label}
          </UiText>
          <UiText size="sm" weight="medium" numberOfLines={1}>
            {model.text}
          </UiText>
        </View>
      </If>
      <View class="h-2 w-full overflow-hidden rounded-(--radius-round) bg-surface3">
        <View class={"h-full rounded-(--radius-round) " + FILLS[model.tone].bg} style={{ width: `${Math.round(model.fraction * 100)}%` }} testID={props.testID ? props.testID + "-fill" : undefined} />
      </View>
    </View>
  );
}

const DIAL = { width: 168, height: 96 } as const;

/** A half-circle dial: a track and the value's arc round the plot's centre, over a plot twice as tall that the box clips to its top half. */
export function GaugeDial(props: { model: MeterModel; testID?: string }): JSX.Element {
  const { model } = props;
  const start = -Math.PI / 2;
  return (
    <View class="items-center gap-1" testID={props.testID} accessibilityLabel={`${model.label} ${model.text}`.trim()}>
      <View style={{ width: DIAL.width, height: DIAL.height, overflow: "hidden" }}>
        <Plot data={[{}]} style={{ width: DIAL.width, height: DIAL.width }} testID={props.testID ? props.testID + "-arc" : undefined}>
          <Arc startAngle={start} endAngle={Math.PI / 2} innerRadius="78%" cornerRadius={RADIUS.round} class="fill-surface3" />
          <If when={model.fraction > 0}>
            <Arc startAngle={start} endAngle={start + model.fraction * Math.PI} innerRadius="78%" cornerRadius={RADIUS.round} class={FILLS[model.tone].arc} />
          </If>
        </Plot>
        <View class="absolute items-center" style={{ left: 0, right: 0, bottom: 0 }}>
          <UiText size="2xl" weight="semibold" numberOfLines={1}>
            {model.text}
          </UiText>
        </View>
      </View>
      <If when={model.label !== ""}>
        <UiText size="sm" color="foreground-muted" numberOfLines={1}>
          {model.label}
        </UiText>
      </If>
    </View>
  );
}

export interface StatModel {
  label: string;
  value: string;
  delta: string;
  trend: string;
  upIsGood: boolean;
  caption: string;
  /** The trend line's numbers (two or more draw it). */
  spark: number[];
  /** 0 to 100, or none. */
  progress: number | undefined;
}

export function statModel(p: Readonly<Record<string, unknown>>): StatModel {
  const spark = Array.isArray(p.spark) ? p.spark.filter((n): n is number => typeof n === "number" && Number.isFinite(n)) : [];
  return {
    label: textOf(p.label),
    value: textOf(p.value),
    delta: textOf(p.delta),
    trend: textOf(p.trend),
    upIsGood: p.upIsGood !== false,
    caption: textOf(p.caption),
    spark: spark.length >= 2 ? spark : [],
    progress: typeof p.progress === "number" && Number.isFinite(p.progress) ? Math.min(100, Math.max(0, p.progress)) : undefined,
  };
}

/** A big-number tile: label, value and change over an optional trend line and progress bar. `framed` leaves its border to the card around it. */
export function StatTile(props: { model: StatModel; framed: boolean; testID?: string }): JSX.Element {
  const { model } = props;
  const deltaColor = (): ColorToken => {
    if (model.trend === "" || model.trend === "flat") return "foreground-muted";
    return (model.upIsGood ? model.trend === "up" : model.trend === "down") ? "status-success" : "status-danger";
  };
  return (
    <View class={props.framed ? "gap-1" : "gap-1 rounded-(--radius-container) border border-border bg-surface1 p-3"} testID={props.testID}>
      <UiText size="sm" color="foreground-muted" numberOfLines={1}>
        {model.label}
      </UiText>
      <View class="flex-row flex-wrap items-baseline gap-x-2">
        <UiText size="2xl" weight="semibold">
          {model.value}
        </UiText>
        <If when={model.delta !== ""}>
          <UiText size="sm" color={deltaColor()}>
            {model.delta}
          </UiText>
        </If>
      </View>
      <If when={model.caption !== ""}>
        <UiText size="sm" color="foreground-muted">
          {model.caption}
        </UiText>
      </If>
      <If when={model.spark.length > 0}>
        <View class="mt-1" testID={props.testID ? props.testID + "-spark" : undefined}>
          {renderChart({ variant: "sparkline", data: model.spark.map((value) => ({ value })) }, { bare: true, height: 36 })}
        </View>
      </If>
      <If when={model.progress !== undefined}>
        <ProgressBar model={{ fraction: (model.progress ?? 0) / 100, label: "", text: "", tone: "default" }} />
      </If>
    </View>
  );
}
