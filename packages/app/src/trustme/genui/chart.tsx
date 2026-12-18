// The spec's Chart component: bar, bars across (hbar), line, pie, area, sparkline, scatter and radar, one
// series (data) or several (series, stacked on request), drawn natively with NSH's Plot. Colours come from the theme's
// status tokens (cyan, green, orange, purple, yellow) — the app has no separate chart palette.
import { signal, View, type JSX } from "nsh";
import { Area, Bar, Dot, Grid, Line, Pie, Plot, PlotAxis, RadialGrid, RadialLine } from "nsh/base/plot";
import { UiText } from "../../ui";
import { records } from "./state";

export type ChartVariant = "bar" | "line" | "pie" | "sparkline" | "area" | "hbar" | "scatter" | "radar";
const VARIANTS: readonly ChartVariant[] = ["bar", "line", "pie", "sparkline", "area", "hbar", "scatter", "radar"];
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
  /** Scatter: each point's x (its position without one). */
  xs: number[];
  /** How many points the series really has (`values` is padded with zeros to the longest series). */
  points: number;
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
  const rawSeries: readonly Record<string, unknown>[] =
    Array.isArray(p.series) && p.series.length > 0
      ? records(p.series)
      : [{ data: Array.isArray(p.data) ? p.data : [] }];
  const count = Math.max(0, ...rawSeries.map((series) => pointsOf(series).length));
  const asked: ChartVariant = VARIANTS.find((v) => v === p.variant) ?? "bar";
  // A radar polygon needs three corners; fewer points are only a bar chart.
  const variant: ChartVariant = asked === "radar" && count < 3 ? "bar" : asked;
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
      xs: Array.from({ length: count }, (_, i) => {
        const x = points[i]?.x;
        return typeof x === "number" && Number.isFinite(x) ? x : i;
      }),
      points: points.length,
    };
  });
  return {
    variant,
    count,
    labels: Array.from({ length: count }, (_, i) => series.map((s) => s.pointLabels[i]).find((label) => label !== undefined)),
    series,
    stacked: p.stacked === true && (variant === "bar" || variant === "area" || variant === "hbar"),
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
  hbar: "Bar chart",
  scatter: "Scatter chart",
  radar: "Radar chart",
};
/** What the hover bubble says: the point's label (or its number), then each series with its value. */
export interface ChartTip {
  title: string;
  rows: { dot: string; name: string; value: string }[];
}

/** One dot of a scatter chart: a point of a series, at its x. */
export interface ScatterRow {
  x: number;
  series: number;
  value: number;
  index: number;
}

function scatterOf(chart: ChartModel): ScatterRow[] {
  return chart.series.flatMap((series, k) =>
    Array.from({ length: series.points }, (_, i) => ({ x: series.xs[i] ?? i, series: k, value: series.values[i] ?? 0, index: i })),
  );
}

/** The dots of a scatter chart's params, series after series (a hover's row index is a place in this list). */
export function scatterRows(p: Readonly<Record<string, unknown>>): ScatterRow[] {
  return scatterOf(chartModel(p));
}

function tipOf(chart: ChartModel, index: number): ChartTip | null {
  if (chart.variant === "scatter") {
    const row = scatterOf(chart)[index];
    const series = row ? chart.series[row.series] : undefined;
    if (!row || !series) return null;
    return {
      title: series.pointLabels[row.index] ?? formatTick(row.x),
      rows: [{ dot: (TONES[series.tone] ?? TONES["chart-1"]!).dot, name: series.label ?? "", value: formatTick(row.value) }],
    };
  }
  if (chart.variant === "pie") {
    const slice = chart.pie[index];
    if (!slice) return null;
    const total = chart.pie.reduce((sum, entry) => sum + Math.max(0, entry.value), 0);
    const share = total > 0 ? ` · ${Math.round((Math.max(0, slice.value) / total) * 100)}%` : "";
    return { title: slice.label, rows: [{ dot: PIE_DOTS[index % PIE_DOTS.length] ?? PIE_DOTS[0], name: "", value: formatTick(slice.value) + share }] };
  }
  if (index < 0 || index >= chart.count) return null;
  return {
    title: chart.labels[index] ?? String(index + 1),
    rows: chart.series.map((series) => ({
      dot: (TONES[series.tone] ?? TONES["chart-1"]!).dot,
      name: series.label ?? "",
      value: formatTick(series.values[index] ?? 0),
    })),
  };
}

/** The bubble for point `index` of a chart's params: the pure side of the hover tooltip (tests read it). */
export function chartTip(p: Readonly<Record<string, unknown>>, index: number): ChartTip | null {
  return tipOf(chartModel(p), index);
}

function TipBubble(props: { tip: () => ChartTip | null }): JSX.Element {
  return (
    <If when={props.tip()}>
      {(tip) => (
        <View class="gap-0.5 rounded-(--radius-container) border border-border bg-surface2 px-2 py-1 shadow-md" testID="genui-chart-tooltip" accessibilityLabel={tip().title}>
          <UiText size="sm" weight="medium">
            {tip().title}
          </UiText>
          <Each of={tip().rows} key="index">
            {(row) => (
              <View class="flex-row items-center gap-2">
                <View class={"size-2 rounded-(--radius-round) " + row().dot} />
                <If when={row().name !== ""}>
                  <UiText size="sm" color="foreground-muted" class="min-w-0 shrink">
                    {row().name}
                  </UiText>
                </If>
                <UiText size="sm">{row().value}</UiText>
              </View>
            )}
          </Each>
        </View>
      )}
    </If>
  );
}

const AXIS_LABEL = "text-foreground-muted text-(length:--text-size-sm)";
/** A gap between a bar and its category name (before it) or its value (after it): the plot draws both flush to the bar. */
const BAR_GAP = "\u00A0\u00A0\u00A0";
const BAR_CORNERS = { topLeft: 4, topRight: 4 } as const;
const BAR_ENDS = { topRight: 4, bottomRight: 4 } as const;

/** The x domain of bars across: from 0 (or the lowest stack) to the longest bar and room past it for its label. */
function acrossDomain(chart: ChartModel, rows: readonly ChartRow[]): [number, number] {
  const low = Math.min(0, ...rows.flatMap((row) => (chart.stacked ? [...row.base, ...row.top] : row.values)));
  const high = Math.max(0, ...rows.flatMap((row) => (chart.stacked ? [...row.base, ...row.top] : row.values)));
  return [low, high + (high - low || 1) * 0.16];
}

/** The room a left axis's labels take beside the plot: its widest text at about 7 pt a character, and a gap (the plot draws them outside its edge). */
export function axisLabelRoom(texts: readonly string[]): number {
  return Math.min(120, Math.max(0, ...texts.map((text) => text.length)) * 7 + 8);
}

/** The room for the tick labels of a value axis that spans these values (and 0). */
function valueAxisRoom(values: readonly number[]): number {
  return axisLabelRoom([formatTick(Math.min(0, ...values)), formatTick(Math.max(0, ...values))]);
}

interface PlotHover {
  interactive: boolean;
  onHoverChange: (e: { index: number | null }) => void;
  tooltipContent: JSX.Element | undefined;
}

/** Both axes' domains of a scatter chart's params: the points' extents with a margin, so no dot sits half out of the plot. */
export function scatterDomains(p: Readonly<Record<string, unknown>>): { x: [number, number]; y: [number, number] } {
  const rows = scatterRows(p);
  const span = (values: number[]): [number, number] => {
    const low = Math.min(...values);
    const high = Math.max(...values);
    if (!Number.isFinite(low)) return [0, 1];
    const margin = (high - low || 1) * 0.08;
    return [low - margin, high + margin];
  };
  return { x: span(rows.map((row) => row.x)), y: span(rows.map((row) => row.value)) };
}

function scatterPlot(chart: ChartModel, p: Readonly<Record<string, unknown>>, name: string, hover: PlotHover): JSX.Element {
  const rows = scatterOf(chart).map((row) => ({ ...row, [`v${row.series}`]: row.value }));
  const domains = scatterDomains(p);
  return (
    <Plot
      data={rows}
      x="x"
      xScale={{ type: "linear", domain: domains.x }}
      yScale={{ type: "linear", domain: domains.y }}
      class="h-full w-full"
      testID="genui-chart-marks-scatter"
      accessibilityLabel={name}
      {...hover}
    >
      <Grid class="stroke-border" />
      <PlotAxis placement="left" ticks={6} format={(value: number) => formatTick(value)} labelClass={AXIS_LABEL} />
      <PlotAxis placement="bottom" ticks={5} format={(value: number) => formatTick(value)} labelClass={AXIS_LABEL} />
      <Each of={chart.series.map((_, k) => k)} key="index">
        {(k: () => number) => (
          <Dot value={`v${k()}`} r={4} class={(TONES[chart.series[k()]?.tone ?? "chart-1"] ?? TONES["chart-1"]!).fill} />
        )}
      </Each>
    </Plot>
  );
}

// A radar's plot is a fixed square with the axis names around it: the names are laid out here, since the plot draws none.
const RADAR = { width: 264, height: 216, plot: 120, labelRadius: 68, labelWidth: 62 } as const;

function radarPlot(chart: ChartModel, rows: readonly ChartRow[], name: string, hover: PlotHover): JSX.Element {
  const top = niceMax(Math.max(0, ...rows.flatMap((row) => row.values)));
  const cx = RADAR.width / 2;
  const cy = RADAR.height / 2;
  return (
    <View class="self-center" style={{ width: RADAR.width, height: RADAR.height }} testID="genui-chart-plot">
      <View class="absolute" style={{ left: cx - RADAR.plot / 2, top: cy - RADAR.plot / 2, width: RADAR.plot, height: RADAR.plot }}>
        <Plot
          data={[...rows]}
          yScale={{ type: "linear", domain: [0, top] }}
          class="h-full w-full"
          testID="genui-chart-marks-radar"
          accessibilityLabel={name}
          {...hover}
        >
          <RadialGrid rings={[top / 4, top / 2, (top * 3) / 4, top]} spokes class="stroke-border" />
          <Each of={chart.series.map((_, k) => k)} key="index">
            {(k: () => number) => {
              const tone = TONES[chart.series[k()]?.tone ?? "chart-1"] ?? TONES["chart-1"]!;
              return (
                <RadialLine
                  radius={(d: ChartRow) => d.values[k()] ?? 0}
                  closed
                  dot
                  dotClass={"size-2 rounded-(--radius-round) " + tone.dot}
                  class={tone.area + " " + tone.stroke + " stroke-2"}
                />
              );
            }}
          </Each>
        </Plot>
      </View>
      <Each of={chart.labels} key="index">
        {(label: () => string | undefined, i: () => number) => {
          const angle = (i() / chart.count) * 2 * Math.PI;
          const side = Math.sin(angle);
          const x = cx + RADAR.labelRadius * side;
          const y = cy - RADAR.labelRadius * Math.cos(angle);
          const left = side > 0.25 ? x : side < -0.25 ? x - RADAR.labelWidth : x - RADAR.labelWidth / 2;
          return (
            <View class="absolute" style={{ left, top: y - 8 - 8 * Math.cos(angle), width: RADAR.labelWidth }}>
              <UiText
                size="sm"
                color="foreground-muted"
                numberOfLines={1}
                class={side > 0.25 ? "text-left" : side < -0.25 ? "text-right" : "text-center"}
              >
                {label() ?? String(i() + 1)}
              </UiText>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

/** A tidy top for a radar's rings: 1, 2, 5 or 10 times a power of ten. */
function niceMax(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const mantissa = value / power;
  return (mantissa <= 1 ? 1 : mantissa <= 2 ? 2 : mantissa <= 5 ? 5 : 10) * power;
}

function seriesMark(chart: ChartModel, k: number): JSX.Element {
  const tone = TONES[chart.series[k]?.tone ?? "chart-1"] ?? TONES["chart-1"]!;
  if (chart.variant === "bar")
    return <Bar value={(d: ChartRow) => d.values[k] ?? 0} stack={chart.stacked ? "stack" : undefined} cornerRadii={BAR_CORNERS} class={tone.fill} />;
  if (chart.variant === "hbar")
    return (
      <Bar
        value={(d: ChartRow) => d.values[k] ?? 0}
        stack={chart.stacked ? "stack" : undefined}
        cornerRadii={BAR_ENDS}
        class={tone.fill}
        label={chart.series.length === 1 ? (d: ChartRow) => BAR_GAP + formatTick(d.values[0] ?? 0) : undefined}
        labelClass={AXIS_LABEL}
      />
    );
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
  // The row under the pointer (or the keys, or a finger): Plot reports it, the bubble reads it.
  const hovered = signal<number | null>(null);
  const tip = () => (hovered() === null ? null : tipOf(chart, hovered()!));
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
            <Plot
              data={[...chart.pie]}
              accessibilityLabel={name}
              class="h-full w-full"
              testID="genui-chart-marks-pie"
              onHoverChange={(e) => hovered.set(e.index)}
              tooltipContent={<TipBubble tip={tip} />}
            >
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
                  <View class={"size-2 rounded-(--radius-round) " + (PIE_DOTS[index() % PIE_DOTS.length] ?? PIE_DOTS[0])} />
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
  const interactive = chart.variant !== "sparkline";
  const hover = {
    interactive,
    onHoverChange: (e: { index: number | null }) => hovered.set(e.index),
    tooltipContent: interactive ? <TipBubble tip={tip} /> : undefined,
  };
  const plotClass = options?.height !== undefined ? "w-full" : "h-48 w-full";
  const across = chart.variant === "hbar";
  const plot =
    chart.variant === "radar" ? (
      radarPlot(chart, rows, name, hover)
    ) : chart.variant === "scatter" ? (
      <View
        class="h-56 w-full"
        style={{ paddingLeft: valueAxisRoom(chart.series.flatMap((series) => series.values)), paddingBottom: 20 }}
        testID="genui-chart-plot"
      >
        {scatterPlot(chart, p, name, hover)}
      </View>
    ) : (
      <View
        class={across ? "w-full" : plotClass}
        style={{
          paddingLeft: across
            ? axisLabelRoom(chart.labels.map((label) => (label ?? "") + BAR_GAP))
            : chart.showAxis
              ? valueAxisRoom(rows.flatMap((row) => (chart.stacked ? [...row.base, ...row.top] : row.values)))
              : 0,
          paddingBottom: chart.showAxis ? 20 : 0,
          ...(across ? { height: Math.max(96, chart.count * 40 + 28) } : options?.height !== undefined ? { height: options.height } : {}),
        }}
        testID="genui-chart-plot"
      >
        <Plot
          data={rows}
          xScale={
            across
              ? { type: "linear", domain: acrossDomain(chart, rows) }
              : chart.variant === "bar"
                ? { type: "band", paddingInner: 0.28, paddingOuter: 0.14 }
                : { type: "point" }
          }
          yScale={across ? { type: "band", paddingInner: 0.28, paddingOuter: 0.14 } : { type: "linear" }}
          class="h-full w-full"
          testID={`genui-chart-marks-${chart.variant}`}
          accessibilityLabel={name}
          {...hover}
        >
          <If when={across}>
            <>
              <PlotAxis placement="left" format={(value: number) => (chart.labels[value] ?? String(value + 1)) + BAR_GAP} labelClass={AXIS_LABEL} />
              <If when={chart.showAxis}>
                <PlotAxis placement="bottom" format={(value: number) => formatTick(value)} labelClass={AXIS_LABEL} />
              </If>
            </>
          </If>
          <If when={chart.showAxis && !across}>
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
    );
  return (
    <View class={bare ? "" : "gap-2"} testID="genui-chart">
      <If when={!bare && title !== undefined}>
        <UiText size="base" weight="medium" testID="genui-chart-title">
          {title ?? ""}
        </UiText>
      </If>
      {plot}
      <If when={!bare && chart.showLegend && chart.series.length > 1}>
        <View class="flex-row flex-wrap items-center gap-x-3 gap-y-1" testID="genui-chart-legend">
          <Each of={chart.series} key="index">
            {(s: () => ChartSeries, k: () => number) => (
              <View class="flex-row items-center gap-1" testID={`genui-chart-legend-${k()}`}>
                <View class={"size-2 rounded-(--radius-round) " + (TONES[s().tone] ?? TONES["chart-1"]!).dot} />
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
