// The context window meter in the composer's toolbar, before Send: a 32 pt touch frame (28 on the pointer) with the ring
// and, on the desktop, a hover card above it with the summary. Pointer sizing: the ring 16, stroke 1.75; touch sizing:
// 12 at 1.75 — smaller than the attach, model and send discs it sits among, inside the same disc-sized press frame.
// The track surface3, the progress drawn clockwise from twelve, and a muted hairline at the share of the window where
// OpenCode starts compacting. Touch-sized the frame takes 6 pt of hit slop on each side to the 44 pt target.
import { Canvas, signal, token, View } from "nsh";
import { isCompact, isNative } from "../../../app";
import { controlSizing, Dialog, HoverCard, Popover, UiText } from "../../../ui";
import { compactionShare, formatSessionCost, formatTokenCount, progressColor, type SessionContextUsage, usageLabel } from "../logic/context-window";
import { COMPOSER_RINGS, composerToolbarGeometry } from "../logic/geometry";

function ContextWindowRing(props: { percentage: number | null; tick: number | null }) {
  const ring = () => COMPOSER_RINGS[controlSizing()];
  return (
    <Canvas
      style={{ width: ring().size, height: ring().size }}
      draw={(cx, { width }) => {
        const center = width / 2;
        const radius = (width - ring().strokeWidth) / 2;
        cx.lineWidth = ring().strokeWidth;
        cx.strokeStyle = token("surface3");
        cx.beginPath();
        cx.arc(center, center, radius, 0, Math.PI * 2);
        cx.stroke();
        const percentage = props.percentage;
        const share = percentage === null ? 0 : Math.max(0, Math.min(100, percentage)) / 100;
        if (percentage !== null && share > 0) {
          cx.strokeStyle = token(progressColor(percentage));
          cx.lineCap = "round";
          cx.beginPath();
          cx.arc(center, center, radius, -Math.PI / 2, -Math.PI / 2 + share * Math.PI * 2);
          cx.stroke();
        }
        // Where OpenCode starts compacting: a hairline across the stroke and a little inside it, muted so it reads on the
        // track and over the arc. The ring's edge is the canvas's, so the mark grows inward.
        const tick = props.tick;
        if (tick === null) return;
        const angle = -Math.PI / 2 + Math.max(0, Math.min(1, tick)) * Math.PI * 2;
        const half = ring().strokeWidth / 2;
        cx.lineWidth = 1;
        cx.lineCap = "butt";
        cx.strokeStyle = token("foreground-muted");
        cx.beginPath();
        cx.moveTo(center + Math.cos(angle) * (radius - half - 1.5), center + Math.sin(angle) * (radius - half - 1.5));
        cx.lineTo(center + Math.cos(angle) * (radius + half), center + Math.sin(angle) * (radius + half));
        cx.stroke();
      }}
    />
  );
}

export function ContextWindowMeter(props: { usage: SessionContextUsage; cost?: number }) {
  const open = signal(false);
  const geometry = () => composerToolbarGeometry(controlSizing() === "touch", isCompact());
  const slop = () => geometry().slop;
  const context = () => {
    const usage = props.usage;
    return usage.usedTokens !== null && usage.maxTokens !== null && usage.percentage !== null
      ? { usedTokens: usage.usedTokens, maxTokens: usage.maxTokens, percentage: Math.round(usage.percentage), compactionTrigger: usage.compactionTrigger }
      : null;
  };
  const sessionCost = () => formatSessionCost(props.cost ?? 0);
  const trigger = () => (
    <View
      class="shrink-0 items-center justify-center rounded-(--radius-control) active:bg-surface2"
      style={{ width: geometry().disc, height: geometry().disc }}
      hitSlop={slop() === undefined ? undefined : { top: slop(), bottom: slop(), left: slop(), right: slop() }}
      focusable
      role={isCompact() ? "button" : "image"}
      accessibilityLabel={usageLabel(props.usage)}
      testID="context-window-meter"
      onPress={isCompact() ? () => open.set(true) : undefined}
    >
      <ContextWindowRing percentage={props.usage.percentage} tick={compactionShare(props.usage)} />
    </View>
  );
  const details = () => (
    <View
      class="gap-1.5"
      style={isCompact() ? undefined : { minWidth: 200 }}
      role={isCompact() ? undefined : "dialog"}
      accessibilityLabel={isCompact() ? undefined : "Context window"}
    >
        <If when={!isCompact()}><UiText size="base">Context window</UiText></If>
        <If
          when={context()}
          else={
            <UiText size="sm" color="foreground-muted" class="leading-[1.4]">
              No context data
            </UiText>
          }
        >
          {(shown) => (
            <>
              <UiText size="base" class="leading-[1.4]">{`${shown().percentage}% used`}</UiText>
              <UiText size="sm" color="foreground-muted" class="leading-[1.4]">
                {`${formatTokenCount(shown().usedTokens)} / ${formatTokenCount(shown().maxTokens)} tokens`}
              </UiText>
              <If when={shown().compactionTrigger}>
                {(trigger) => (
                  <UiText size="sm" color="foreground-muted" class="leading-[1.4]">
                    {`Compacts at ${formatTokenCount(trigger())}`}
                  </UiText>
                )}
              </If>
            </>
          )}
        </If>
        <If when={sessionCost()}>
          {(cost) => (
            <UiText size="sm" color="foreground-muted" class="leading-[1.4]">
              {`Session cost ${cost()}`}
            </UiText>
          )}
        </If>
    </View>
  );
  return (
    <If when={isCompact()} else={
      <If when={isNative} else={
        <HoverCard placement="top" align="center" offset={8} class="px-2 py-1" testID="context-window-details" trigger={trigger()}>
          {details()}
        </HoverCard>
      }>
        <Popover placement="top" align="center" offset={8} class="px-2 py-1" testID="context-window-details" trigger={trigger()}>
          {details()}
        </Popover>
      </If>
    }>
      {trigger()}
      <Dialog open={open()} onClose={() => open.set(false)} fitContent title="Context window" testID="context-window-details">
        <View class="gap-3">{details()}</View>
      </Dialog>
    </If>
  );
}
