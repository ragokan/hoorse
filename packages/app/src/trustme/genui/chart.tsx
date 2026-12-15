// The spec's Chart component: bar, line, pie, area and sparkline, one series (data) or several
// (series, stacked on request), drawn natively with NSH's Plot. Colours come from the theme's
// status tokens (cyan, green, orange, purple, yellow) — the app has no separate chart palette.
import { View, type JSX } from "nsh";
import { Area, Bar, Grid, Line, Pie, Plot, PlotAxis } from "nsh/base/plot";
import { UiText } from "../../ui";
import { records } from "./state";

export type ChartVariant = "bar" | "line" | "pie" | "sparkline" | "area";
const VARIANTS: readonly ChartVariant[] = ["bar", "line", "pie", "sparkline", "area"];
const COLORS = ["emphasis", "secondary", "alpha-70", "white", "white-70", "white-50"] as const;
type NamedColor = (typeof COLORS)[number];

interface ToneClasses {
  readonly fill: string;
  readonly stroke: string;
  readonly area: string;
  readonly dot: string;
}
const TONES: Record<string, ToneClasses> = {
  emphasis: { fill: "fill-foreground", stroke: "stroke-foreground", area: "fill-foreground/25", dot: "bg-foreground" },
  secondary: { fill: "fill-foreground-muted", stroke: "stroke-foreground-muted", area: "fill-foreground-muted/25", dot: "bg-foreground-muted" },
  "alpha-70": { fill: "fill-foreground-secondary", stroke: "stroke-foreground-secondary", area: "fill-foreground-secondary/25", dot: "bg-foreground-secondary" },
  white: { fill: "fill-foreground", stroke: "stroke-foreground", area: "fill-foreground/25", dot: "bg-foreground" },
  "white-70": { fill: "fill-foreground-secondary", stroke: "stroke-foreground-secondary", area: "fill-foreground-secondary/25", dot: "bg-foreground-secondary" },
  "white-50": { fill: "fill-foreground-muted", stroke: "stroke-foreground-muted", area: "fill-foreground-muted/25", dot: "bg-foreground-muted" },
  "chart-1": { fill: "fill-status-running", stroke: "stroke-status-running", area: "fill-status-running/25", dot: "bg-status-running" },
  "chart-2": { fill: "fill-status-success", stroke: "stroke-status-success", area: "fill-status-success/25", dot: "bg-status-success" },
  "chart-3": { fill: "fill-status-warning", stroke: "stroke-status-warning", area: "fill-status-warning/25", dot: "bg-status-warning" },
  "chart-4": { fill: "fill-status-merged", stroke: "stroke-status-merged", area: "fill-status-merged/25", dot: "bg-status-merged" },
  "chart-5": { fill: "fill-status-idle", stroke: "stroke-status-idle", area: "fill-status-idle/25", dot: "bg-status-idle" },
};
const PALETTE = ["chart-1", "chart-2", "chart-3", "chart-4", "chart-5"] as const;
const PIE_FILLS = ["fill-status-running", "fill-status-success", "fill-status-warning", "fill-status-merged", "fill-status-idle"] as const;
const PIE_DOTS = ["bg-status-running", "bg-status-success", "bg-status-warning", "bg-status-merged", "bg-status-idle"] as const;

export interface ChartRow {
  values: readonly number[];
  base: readonly number[];
  top: readonly number[];
}

interface ChartSeries {
  label: string | undefined;
  tone: string;
  values: number[];
  pointLabels: (string | undefined)[];
}

export interface ChartModel {
  variant: ChartVariant;
  count: number;
  labels: (string | undefined)[];
  series: ChartSeries[];
  stacked: boolean;
  showAxis: boolean;
  showLegend: boolean;
  title: string | undefined;
  pie: { label: string; value: number }[];
}

const numberOf = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const textOf = (value: unknown) => (typeof value === "string" ? value : undefined);
const pointsOf = (series: Record<string, unknown>): readonly Record<string, unknown>[] => records(series.data);
const isNamedColor = (value: unknown): value is NamedColor =>
  typeof value === "string" && (COLORS as readonly string[]).includes(value);
const isTone = (value: unknown): value is string => typeof value === "string" && Object.hasOwn(TONES, value);

/** The chart's normalised model (pure; tests read its rows, series and pie slices). */
export function chartModel(p: Readonly<Record<string, unknown>>): ChartModel {
  const variant: ChartVariant = VARIANTS.find((v) => v === p.variant) ?? "bar";
  const rawSeries: readonly Record<string, unknown>[] =
    Array.isArray(p.series) && p.series.length > 0
      ? records(p.series)
      : [{ data: Array.isArray(p.data) ? p.data : [] }];
  let pie: { label: string; value: number }[] = [];
  if (variant === "pie") {
    if (Array.isArray(p.data) && p.data.length > 0) {
      const points = records(p.data);
      pie = points.map((point, index) => ({
        label: textOf(point.label) ?? String(index + 1),
        value: numberOf(point.value),
      }));
    } else {
      pie = rawSeries.map((series, index) => ({
        label: textOf(series.label) ?? `Series ${index + 1}`,
        value: pointsOf(series).reduce((sum, point) => sum + numberOf(point.value), 0),
      }));
    }
  }
  const count = Math.max(0, ...rawSeries.map((series) => pointsOf(series).length));
  const series: ChartSeries[] = rawSeries.map((raw, index) => {
    const points = pointsOf(raw);
    const color = raw.color;
    const tone: string = isTone(color)
      ? color
      : rawSeries.length === 1
        ? isNamedColor(p.color)
          ? p.color
          : "chart-1"
        : (PALETTE[index % PALETTE.length] ?? "chart-1");
    return {
      label: textOf(raw.label),
      tone,
      values: Array.from({ length: count }, (_, i) => numberOf(points[i]?.value)),
      pointLabels: Array.from({ length: count }, (_, i) => textOf(points[i]?.label)),
    };
  });
  return {
    variant,
    count,
    labels: Array.from({ length: count }, (_, i) => series.map((s) => s.pointLabels[i]).find((label) => label !== undefined)),
    series,
    stacked: p.stacked === true && (variant === "bar" || variant === "area"),
    showAxis: p.showAxis === true,
    showLegend: p.showLegend === true,
    title: textOf(p.title)?.trim() || undefined,
    pie,
  };
}

export function chartRows(p: Readonly<Record<string, unknown>>): ChartRow[] {
  const chart = chartModel(p);
  return Array.from({ length: chart.count }, (_, i) => {
    const values = chart.series.map((series) => series.values[i] ?? 0);
    let up = 0;
    let down = 0;
    const base = values.map((value) => {
      if (!chart.stacked) return 0;
      if (value < 0) {
        const start = down;
        down += value;
        return start;
      }
      const start = up;
      up += value;
      return start;
    });
    return { values, base, top: values.map((value, k) => (base[k] ?? 0) + value) };
  });
}

const formatTick = (value: number) => (Math.round(value * 100) / 100).toLocaleString("en-US");
const KIND_NAMES: Record<ChartVariant, string> = {
  bar: "Bar chart",
  line: "Line chart",
  pie: "Pie chart",
  sparkline: "Sparkline",
  area: "Area chart",
};
const AXIS_LABEL = "text-foreground-muted text-(length:--text-size-sm)";
const BAR_CORNERS = { topLeft: 4, topRight: 4 } as const;

function seriesMark(chart: ChartModel, k: number): JSX.Element {
  const tone = TONES[chart.series[k]?.tone ?? "chart-1"] ?? TONES["chart-1"]!;
  if (chart.variant === "bar")
    return <Bar value={(d: ChartRow) => d.values[k] ?? 0} stack={chart.stacked ? "stack" : undefined} cornerRadii={BAR_CORNERS} class={tone.fill} />;
  if (chart.variant === "area")
    return <Area y1={(d: ChartRow) => d.top[k] ?? 0} y0={(d: ChartRow) => d.base[k] ?? 0} class={tone.area + " " + tone.stroke + " stroke-2"} />;
  return <Line y={(d: ChartRow) => d.values[k] ?? 0} class={tone.stroke + " stroke-2"} dot={chart.variant === "line"} />;
}

export interface RenderChartOptions {
  bare?: boolean;
  height?: number;
}

export function renderChart(p: Readonly<Record<string, unknown>>, options?: RenderChartOptions): JSX.Element {
  const chart = chartModel(p);
  const bare = options?.bare === true;
  const title = chart.title;
  const name =
    chart.series.length < 2
      ? KIND_NAMES[chart.variant]
      : `${KIND_NAMES[chart.variant]}: ${chart.series.map((series, k) => series.label ?? `Series ${k + 1}`).join(", ")}`;
  if (chart.variant === "pie") {
    if (chart.pie.length === 0)
      return (
        <View testID="genui-chart">
          <UiText size="base" color="foreground-muted">
            No chart data
          </UiText>
        </View>
      );
    return (
      <View class={bare ? "" : "gap-2"} testID="genui-chart">
        <If when={!bare && title !== undefined}>
          <UiText size="base" weight="medium" testID="genui-chart-title">
            {title ?? ""}
          </UiText>
        </If>
        <View class="flex-row flex-wrap items-center gap-4">
          <View class="h-44 w-44" testID="genui-chart-plot">
            <Plot data={[...chart.pie]} accessibilityLabel={name} class="h-full w-full" testID="genui-chart-marks-pie">
              <Pie
                value={(row: { value: number }) => row.value}
                innerRadius="58%"
                padAngle={0.02}
                sliceClass={(_row: unknown, index: number) => PIE_FILLS[index % PIE_FILLS.length] ?? PIE_FILLS[0]}
              />
            </Plot>
          </View>
          <View class="min-w-0 flex-1 gap-1" testID="genui-chart-legend">
            <Each of={chart.pie} key={(_entry: unknown, index: number) => String(index)}>
              {(slice, index) => (
                <View class="flex-row items-center gap-2">
                  <View class={"size-2 rounded-full " + (PIE_DOTS[index() % PIE_DOTS.length] ?? PIE_DOTS[0])} />
                  <UiText size="sm" color="foreground-muted" class="min-w-0 flex-1" numberOfLines={1}>
                    {slice().label}
                  </UiText>
                  <UiText size="sm" numberOfLines={1}>
                    {formatTick(slice().value)}
                  </UiText>
                </View>
              )}
            </Each>
          </View>
        </View>
      </View>
    );
  }
  if (chart.count === 0)
    return (
      <View testID="genui-chart">
        <UiText size="base" color="foreground-muted">
          No chart data
        </UiText>
      </View>
    );
  const rows = chartRows(p);
  const interactive = chart.variant === "bar" || chart.variant === "line";
  const plotClass = options?.height !== undefined ? "w-full" : "h-48 w-full";
  return (
    <View class={bare ? "" : "gap-2"} testID="genui-chart">
      <If when={!bare && title !== undefined}>
        <UiText size="base" weight="medium" testID="genui-chart-title">
          {title ?? ""}
        </UiText>
      </If>
      <View
        class={plotClass}
        style={options?.height !== undefined ? { height: options.height } : undefined}
        testID="genui-chart-plot"
      >
        <Plot
          data={rows}
          xScale={chart.variant === "bar" ? { type: "band", paddingInner: 0.28, paddingOuter: 0.14 } : { type: "point" }}
          yScale={{ type: "linear" }}
          class="h-full w-full"
          testID={`genui-chart-marks-${chart.variant}`}
          interactive={interactive}
          accessibilityLabel={name}
        >
          <If when={chart.showAxis}>
            <>
              <Grid class="stroke-border" />
              <PlotAxis placement="left" format={(value: number) => formatTick(value)} labelClass={AXIS_LABEL} />
              <PlotAxis
                placement="bottom"
                format={(value: number) => chart.labels[value] ?? String(value + 1)}
                labelClass={AXIS_LABEL}
              />
            </>
          </If>
          <Each of={chart.series.map((_, k) => k)} key="index">
            {(k: () => number) => seriesMark(chart, k())}
          </Each>
        </Plot>
      </View>
      <If when={!bare && chart.showLegend && chart.series.length > 1}>
        <View class="flex-row flex-wrap items-center gap-x-3 gap-y-1" testID="genui-chart-legend">
          <Each of={chart.series} key="index">
            {(s: () => ChartSeries, k: () => number) => (
              <View class="flex-row items-center gap-1" testID={`genui-chart-legend-${k()}`}>
                <View class={"size-2 rounded-full " + (TONES[s().tone] ?? TONES["chart-1"]!).dot} />
                <UiText size="sm" color="foreground-muted">
                  {s().label ?? `Series ${k() + 1}`}
                </UiText>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}
