// The chat outline: one tick per prompt down the chat's left edge; hovering magnifies the ticks near the
// pointer (a dock) and previews the prompt, a press jumps to it (`ChatOutlineRail`, `ChatOutlineTick`).
// Hover is tracked on the rail and the slots (the pressables, which keep their size): a magnified pill never
// moves the box under the pointer. A long chat's ticks are one control (`OutlineStrip`).
import { Canvas, cleanup, computed, inputModality, type JSX, pixelRatio, signal, Text, token, untracked, View } from "nsh";
import { Pressable } from "../../../ui/controls/pressable";
import { textSize } from "../../../ui/text";
import {
  CHAT_OUTLINE_RAIL_LEFT,
  CHAT_OUTLINE_RAIL_WIDTH,
  createChatOutlineHoverIntent,
  createStripPlace,
  OUTLINE_MAGNIFY_RADIUS,
  promptTickMagnification,
  stripTicks,
  type ChatOutlineHoverIntent,
  type ChatPrompt,
} from "./model";

const SLOT_HEIGHT = 8;
const RESTING_PILL_HEIGHT = 2;
const MAGNIFIED_PILL_HEIGHT = 4;
const RESTING_PILL_WIDTH = 10;
const ACTIVE_PILL_WIDTH = 18;
const MAGNIFIED_PILL_WIDTH = 26;
const PREVIEW_WIDTH = 260;
const PREVIEW_HEIGHT = 48;
const PREVIEW_GAP = 4;
/** With more prompts than this the ticks stop being views of their own: a view each made most of a long chat's opening. */
const SEPARATE_TICKS_MAX = 100;
/** A tick's slot: the pill's place in it, and the corners of its focus ring. */
const TICK_SLOT = "items-start justify-center rounded-(--radius-legacy-2) pl-1";
/** How long a tick the pointer left stays a view: its pill eases back to rest first (`duration-150`). */
const EASE_BACK_MS = 200;

export interface ChatOutlineRailProps {
  prompts: readonly ChatPrompt[];
  activeMessageID: string | null;
  onJumpToPrompt: (messageID: string) => void;
}

/** The tick under attention and the hover intent behind it; `left` hears the tick the attention moved from. */
function createAttention(left?: (index: number) => void) {
  const hovered = signal<number | null>(null);
  const focused = signal<number | null>(null);
  // The pointer owns the magnified band while it is on the rail; keyboard focus drives the same band
  // and preview once the pointer leaves.
  const attention = () => hovered() ?? focused();
  const moving = (move: () => void) => {
    const from = untracked(attention);
    move();
    if (from !== null && from !== untracked(attention)) left?.(from);
  };
  const intent = createChatOutlineHoverIntent({
    activate: (index) => moving(() => hovered.set(index)),
    schedule: (callback, delayMs) => setTimeout(callback, delayMs) as unknown as number,
    cancel: (timerId) => clearTimeout(timerId),
  });
  cleanup(() => intent.dispose());
  return { attention, focused, intent, focus: (index: number | null) => moving(() => focused.set(index)) };
}

/**
 * A tick's pill, and the prompt's preview while the tick has the attention. `offset`: how many slots it is from the
 * tick that has it, null outside the magnified band.
 */
function TickMark(props: { offset: number | null; active: boolean; preview: string }) {
  const hasAttention = () => props.offset === 0;
  const magnification = () => (props.offset === null ? 0 : promptTickMagnification(props.offset));
  const resting = () => (props.active ? ACTIVE_PILL_WIDTH : RESTING_PILL_WIDTH);
  return (
    <>
      <View
        class={`rounded-(--radius-round) transition-all duration-150 ease-out ${hasAttention() ? "bg-foreground" : props.active ? "bg-foreground-muted" : "bg-foreground/14"}`}
        style={{
          width: resting() + magnification() * (MAGNIFIED_PILL_WIDTH - resting()),
          height: RESTING_PILL_HEIGHT + magnification() * (MAGNIFIED_PILL_HEIGHT - RESTING_PILL_HEIGHT),
        }}
        testID="chat-outline-pill"
      />
      <If when={hasAttention()}>
        <View
          class="pointer-events-none absolute justify-center rounded-(--radius-legacy-8) border border-border bg-surface2 px-3 shadow-md"
          style={{ left: CHAT_OUTLINE_RAIL_WIDTH + PREVIEW_GAP, top: "50%", marginTop: -PREVIEW_HEIGHT / 2, width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT }}
          accessibilityElementsHidden
          testID="chat-outline-preview"
        >
          <Text class={`${textSize.sm} text-foreground`} style={{ numberOfLines: 2 }}>
            {props.preview}
          </Text>
        </View>
      </If>
    </>
  );
}

const bandOffset = (index: number, attention: number | null): number | null => {
  const distance = index - (attention ?? Number.NaN);
  return Math.abs(distance) < OUTLINE_MAGNIFY_RADIUS ? distance : null;
};

export function ChatOutlineRail(props: ChatOutlineRailProps) {
  return (
    <If when={props.prompts.length <= SEPARATE_TICKS_MAX} else={<OutlineStrip {...props} />}>
      <OutlineTicks {...props} />
    </If>
  );
}

function RailFrame(props: { intent: ChatOutlineHoverIntent; role?: "tablist"; children: JSX.Element }) {
  return (
    <View
      class="absolute items-center justify-center"
      style={{ left: CHAT_OUTLINE_RAIL_LEFT, top: "10%", bottom: "10%", width: CHAT_OUTLINE_RAIL_WIDTH, zIndex: 2 }}
      role={props.role}
      testID="chat-outline-rail"
      onMouseEnter={(event) => props.intent.enter(event.pagePosition)}
      onMouseMove={(event) => props.intent.move(event.pagePosition)}
      onMouseLeave={() => props.intent.leave()}
    >
      {props.children}
    </View>
  );
}

function OutlineTicks(props: ChatOutlineRailProps) {
  const { attention, focused, focus, intent } = createAttention();
  const focusLeft = (index: number) => {
    if (focused() === index) focus(null);
  };
  return (
    <RailFrame intent={intent} role="tablist">
      <Each of={props.prompts} key={(prompt) => prompt.messageID}>
        {(prompt, index) => {
          // Computeds, so a move of the pointer or of the active prompt runs only the ticks whose value changed: there is a
          // tick per prompt, and the band is a few ticks wide.
          const active = computed(() => prompt().messageID === props.activeMessageID);
          const offset = computed(() => bandOffset(index(), attention()));
          return (
            // The slot is the pressable itself (two views per tick, not three): same box, same alignment.
            <Pressable
              class={TICK_SLOT}
              style={{ width: CHAT_OUTLINE_RAIL_WIDTH, flexBasis: SLOT_HEIGHT, flexShrink: 1 }}
              focusRing="inside"
              role="tab"
              selected={active()}
              accessibilityLabel={`${index() + 1} of ${props.prompts.length}: ${prompt().preview}`}
              testID={`chat-outline-tick-${prompt().messageID}`}
              onMouseEnter={() => intent.pointAt(index())}
              onFocusIn={() => focus(index())}
              onFocusOut={() => focusLeft(index())}
              onPress={() => {
                props.onJumpToPrompt(prompt().messageID);
                focusLeft(index());
              }}
            >
              <TickMark offset={offset()} active={active()} preview={prompt().preview} />
            </Pressable>
          );
        }}
      </Each>
    </RailFrame>
  );
}

/**
 * The ticks of a long chat as one control: one drawing of the ticks at rest, and views for those the pointer or the
 * focus magnifies, in the same places. The arrow keys, Home and End move over the prompts and Return jumps, as a
 * screen reader's increment, decrement and press do.
 */
function OutlineStrip(props: ChatOutlineRailProps) {
  const eased = signal<readonly { index: number; until: number }[]>([]);
  let easing: ReturnType<typeof setTimeout> | undefined;
  const easingStill = () => eased().filter((tick) => tick.until > Date.now());
  const { attention, focus, intent } = createAttention((index) => {
    eased.set([...untracked(easingStill), { index, until: Date.now() + EASE_BACK_MS }]);
    clearTimeout(easing);
    easing = setTimeout(() => eased.set([]), EASE_BACK_MS);
  });
  cleanup(() => clearTimeout(easing));

  // The rail's place in the pane, before the layout puts it on whole pixels.
  const paneHeight = signal(0);
  const height = () => Math.min(paneHeight() * 0.8, props.prompts.length * SLOT_HEIGHT);
  const top = () => (paneHeight() - height()) / 2;
  const slot = () => height() / props.prompts.length;
  const ticks = computed(() => stripTicks({ count: props.prompts.length, slot: slot(), top: top(), pixel: 1 / pixelRatio() }));
  const last = () => props.prompts.length - 1;
  const activeIndex = computed(() => props.prompts.findIndex((prompt) => prompt.messageID === props.activeMessageID));
  const place = createStripPlace({
    last,
    reading: () => Math.max(0, activeIndex()),
    preview: focus,
    schedule: (callback, delayMs) => setTimeout(callback, delayMs) as unknown as number,
    cancel: (timerId) => clearTimeout(timerId),
  });
  cleanup(() => place.dispose());
  const current = place.current;
  // Shown as long as the control has the keyboard, with the preview or without it.
  const ringAt = computed(() => (place.hasFocus() && inputModality() === "keyboard" ? current() : null));

  // The band, and as many ticks beyond it as its tallest pill overlaps, so the drawing never shows through it wrongly.
  const drawnApart = computed(() => {
    const reach = OUTLINE_MAGNIFY_RADIUS + Math.ceil(MAGNIFIED_PILL_HEIGHT / Math.max(slot(), 0.01));
    const apart = new Set<number>();
    for (const center of [attention(), ringAt(), ...eased().map((tick) => tick.index)])
      if (center !== null) for (let index = Math.max(0, center - reach); index <= Math.min(last(), center + reach); index++) apart.add(index);
    return apart;
  });
  const apartInOrder = computed(() => [...drawnApart()].sort((left, right) => left - right));

  let pointed: number | null = null;
  const pointAt = (y: number) => {
    const index = ticks().indexAt(y);
    if (index === pointed) return;
    pointed = index;
    intent.pointAt(index);
  };
  const keys: Record<string, () => void> = {
    ArrowUp: () => place.step(current() - 1),
    ArrowDown: () => place.step(current() + 1),
    Home: () => place.step(0),
    End: () => place.step(last()),
  };
  return (
    <>
      <View class="pointer-events-none absolute inset-y-0 w-0" onLayout={(event) => paneHeight.set(event.bounds.size.height)} />
      <RailFrame intent={intent}>
        <View
          class="shrink"
          style={{ width: CHAT_OUTLINE_RAIL_WIDTH, height: props.prompts.length * SLOT_HEIGHT }}
          focusable
          role="adjustable"
          accessibilityLabel="Prompts"
          accessibilityValue={{ min: 1, max: props.prompts.length, now: current() + 1, text: `${current() + 1} of ${props.prompts.length}: ${props.prompts[current()]!.preview}` }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={(event) => place.stepUnseen(current() + (event.actionName === "increment" ? 1 : -1))}
          captureKeys={["up", "down", "home", "end"]}
          onKeyDown={(event) => keys[event.key]?.()}
          testID="chat-outline-strip"
          onMouseEnter={(event) => pointAt(event.position.y)}
          onMouseMove={(event) => pointAt(event.position.y)}
          onMouseLeave={() => (pointed = null)}
          onFocusIn={() => {
            place.focusIn();
            if (inputModality() === "keyboard") place.step(current());
            else focus(pointed);
          }}
          onFocusOut={() => place.focusOut()}
          onPress={(event) => {
            // No clicks: Return, Space or a screen reader's press, which have no place on the rail.
            props.onJumpToPrompt(props.prompts[event.clickCount ? ticks().indexAt(event.position.y) : current()]!.messageID);
            place.pressed(!event.clickCount);
          }}
        >
          <Canvas
            class="pointer-events-none absolute inset-x-0"
            // The first and the last pill reach past their slots when those are thinner than a pill.
            style={{ top: -RESTING_PILL_HEIGHT, bottom: -RESTING_PILL_HEIGHT }}
            draw={(cx) => {
              // As the ticks' views are: a pill per tick, each on whole pixels, the later ones over the earlier.
              for (let index = 0; index <= last(); index++) {
                if (drawnApart().has(index)) continue;
                const active = index === activeIndex();
                cx.fillStyle = active ? token("foreground-muted") : `${token("foreground").slice(0, 7)}24`; // `bg-foreground/14`
                cx.beginPath();
                cx.roundRect(4, ticks().middle(index) + RESTING_PILL_HEIGHT / 2, active ? ACTIVE_PILL_WIDTH : RESTING_PILL_WIDTH, RESTING_PILL_HEIGHT, RESTING_PILL_HEIGHT / 2);
                cx.fill();
              }
            }}
          />
          <Each of={apartInOrder()} key={(index) => index}>
            {(index) => {
              // At rest in its first frame, so its pill grows from there as a tick that was always a view does.
              const mounted = signal(false);
              const frame = requestAnimationFrame(() => mounted.set(true));
              cleanup(() => cancelAnimationFrame(frame));
              const offset = computed(() => (mounted() ? bandOffset(index(), attention()) : null));
              return (
                <View
                  class={`pointer-events-none absolute left-0 ${TICK_SLOT} ${ringAt() === index() ? "outline-2 outline-accent-bright -outline-offset-2" : ""}`}
                  testID={ringAt() === index() ? "chat-outline-focus" : undefined}
                  style={{ width: CHAT_OUTLINE_RAIL_WIDTH, top: index() * slot(), height: slot() }}
                >
                  <TickMark offset={offset()} active={index() === activeIndex()} preview={props.prompts[index()]?.preview ?? ""} />
                </View>
              );
            }}
          </Each>
        </View>
      </RailFrame>
    </>
  );
}
