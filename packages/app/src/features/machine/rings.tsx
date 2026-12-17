// The resource rings: two pairs in a 2×2 column on
// compact (< 600 pt, gap 10) or one row on wide (gap 14); each card `surface1`, 1 px `border`, radius 12,
// padding 12×8 compact / 18×8 wide, gap 10 / 14, centered: a 72 pt (compact) or 92 pt (wide) ring
// (viewBox 100: r 44, stroke 9 on a `surface4` track, the arc from 12 o'clock with round caps; the
// metric's color, `status-warning` from 75 %, `status-danger` from 90 %) holding the value (`lg` compact /
// `2xl` wide bold, tabular) and label (`sm` muted), then the detail lines (`sm` muted, centered, gap 2;
// figures `foreground` semibold).
import { Canvas, type JSX, Text, token, View } from "nsh";
import type { MachineSnapshot } from "@hoorse/protocol/machine";
import { isCompact } from "../../app";
import { machineBytes, machineCpu, machineUsage } from "../../core/ext";
import { cx, textSize, UiText, weightClass } from "../../ui";

type Metric = "CPU" | "Memory" | "Disk" | "Swap";
const METRIC_COLORS = {
  CPU: "status-running",
  Memory: "status-success",
  Disk: "status-merged",
  Swap: "status-neutral",
} as const;

export function ringColor(label: Metric, value: number | null): "status-danger" | "status-warning" | (typeof METRIC_COLORS)[Metric] {
  if (value !== null && value >= 90) return "status-danger";
  if (value !== null && value >= 75) return "status-warning";
  return METRIC_COLORS[label];
}

function Ring(props: { label: Metric; value: number | null }) {
  const size = () => (isCompact() ? 72 : 92);
  const fraction = () => Math.min(1, (props.value ?? 0) / 100);
  return (
    <View
      accessible
      accessibilityLabel={`${props.label}, ${machineCpu(props.value)}`}
      testID={`machine-ring-${props.label.toLowerCase()}`}
      class="items-center justify-center"
      style={{ minHeight: size(), width: size() }}
    >
      <Canvas
        class="absolute left-0 top-0"
        style={{ width: size(), height: size(), pointerEvents: "none" }}
        draw={(cx, { width }) => {
          const scale = width / 100;
          cx.lineWidth = 9 * scale;
          cx.strokeStyle = token("surface4");
          cx.beginPath();
          cx.arc(50 * scale, 50 * scale, 44 * scale, 0, Math.PI * 2);
          cx.stroke();
          const part = fraction();
          if (part <= 0) return;
          cx.strokeStyle = token(ringColor(props.label, props.value));
          cx.lineCap = "round";
          cx.beginPath();
          cx.arc(50 * scale, 50 * scale, 44 * scale, -Math.PI / 2, -Math.PI / 2 + part * Math.PI * 2);
          cx.stroke();
        }}
      />
      <UiText size={isCompact() ? "lg" : "2xl"} weight="bold" style={{ fontVariant: ["tabular-nums"] }}>
        {machineCpu(props.value)}
      </UiText>
      <UiText size="sm" color="foreground-muted">
        {props.label}
      </UiText>
    </View>
  );
}

function Card(props: { label: Metric; value: number | null; children?: JSX.Element }) {
  return (
    <View
      class="min-w-0 flex-1 items-center gap-[10px] rounded-(--radius-container) border border-border-over-page bg-surface1 px-2 py-3 md:gap-[14px] md:py-[18px]"
      testID={`machine-card-${props.label.toLowerCase()}`}
    >
      <Ring label={props.label} value={props.value} />
      <View class="gap-0.5">{props.children}</View>
    </View>
  );
}

/** A centered detail line; `Strong` marks a figure. */
function Detail(props: { children?: JSX.Element }) {
  return (
    <UiText size="sm" color="foreground-muted" style={{ textAlign: "center" }}>
      {props.children}
    </UiText>
  );
}

function Strong(props: { children?: JSX.Element }) {
  return <Text class={cx(weightClass("semibold"), "text-foreground", textSize.sm)}>{props.children}</Text>;
}

function MetricLine(props: { used: number; total: number; precision?: number; base?: number }) {
  return (
    <Detail>
      <Strong>{machineBytes(props.used, props.precision, props.base)}</Strong>
      {` of ${machineBytes(props.total, undefined, props.base)}`}
    </Detail>
  );
}

export function MachineRings(props: { snapshot: MachineSnapshot }) {
  const s = () => props.snapshot;
  return (
    <View class="flex-col gap-[10px] md:flex-row md:gap-[14px]" testID="machine-rings">
      <View class="grow-0 basis-auto flex-row gap-[10px] md:grow md:basis-0 md:gap-[14px]">
        <Card label="CPU" value={s().cpu.total}>
          <Detail>
            <Strong>{machineCpu(s().cpu.total)}</Strong>
            {` of ${s().cores} cores`}
          </Detail>
          <Detail>{`user ${machineCpu(s().cpu.user)} · system ${machineCpu(s().cpu.system)}`}</Detail>
          <Detail>{`load ${s().cpu.load.map((n) => n.toFixed(1)).join(" · ")}`}</Detail>
        </Card>
        <Card label="Memory" value={machineUsage(s().memory.used, s().memory.total)}>
          <MetricLine used={s().memory.used} total={s().memory.total} precision={1} />
          <Detail>{`wired ${machineBytes(s().memory.wired)}`}</Detail>
          <Detail>{`compressed ${machineBytes(s().memory.compressed)}`}</Detail>
        </Card>
      </View>
      <View class="grow-0 basis-auto flex-row gap-[10px] md:grow md:basis-0 md:gap-[14px]">
        <Card label="Disk" value={machineUsage(s().disk.used, s().disk.total)}>
          <MetricLine used={s().disk.used} total={s().disk.total} base={1000} />
          <Detail>{`${machineBytes(s().disk.free, 0, 1000)} free`}</Detail>
        </Card>
        <Card label="Swap" value={machineUsage(s().swap.used, s().swap.total)}>
          <MetricLine used={s().swap.used} total={s().swap.total} />
          <Detail>grows when memory runs low</Detail>
        </Card>
      </View>
    </View>
  );
}
