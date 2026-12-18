// The chat outline: one tick per prompt down the chat's left edge; hovering magnifies the ticks near the
// pointer (a dock) and previews the prompt, a press jumps to it (`ChatOutlineRail`, `ChatOutlineTick`).
// Hover is tracked on the rail and the slots (the pressables, which keep their size): a magnified pill never
// moves the box under the pointer.
import { cleanup, computed, signal, Text, View } from "nsh";
import { Pressable } from "../../../ui/controls/pressable";
import { textSize } from "../../../ui/text";
import {
  CHAT_OUTLINE_RAIL_LEFT,
  CHAT_OUTLINE_RAIL_WIDTH,
  createChatOutlineHoverIntent,
  OUTLINE_MAGNIFY_RADIUS,
  promptTickMagnification,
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

export interface ChatOutlineRailProps {
  prompts: readonly ChatPrompt[];
  activeMessageID: string | null;
  onJumpToPrompt: (messageID: string) => void;
}

export function ChatOutlineRail(props: ChatOutlineRailProps) {
  const hovered = signal<number | null>(null);
  const focused = signal<number | null>(null);
  const intent = createChatOutlineHoverIntent({
    activate: (index) => hovered.set(index),
    schedule: (callback, delayMs) => setTimeout(callback, delayMs) as unknown as number,
    cancel: (timerId) => clearTimeout(timerId),
  });
  cleanup(() => intent.dispose());
  // The pointer owns the magnified band while it is on the rail; keyboard focus drives the same band
  // and preview once the pointer leaves.
  const attention = () => hovered() ?? focused();
  const focusChange = (index: number, on: boolean) => {
    if (on) focused.set(index);
    else if (focused() === index) focused.set(null);
  };
  return (
    <View
      class="absolute items-center justify-center"
      style={{ left: CHAT_OUTLINE_RAIL_LEFT, top: "10%", bottom: "10%", width: CHAT_OUTLINE_RAIL_WIDTH, zIndex: 2 }}
      role="tablist"
      testID="chat-outline-rail"
      onMouseEnter={(event) => intent.enter(event.pagePosition)}
      onMouseMove={(event) => intent.move(event.pagePosition)}
      onMouseLeave={() => intent.leave()}
    >
      <Each of={props.prompts} key={(prompt) => prompt.messageID}>
        {(prompt, index) => {
          // Computeds, so a move of the pointer or of the active prompt runs only the ticks whose value changed: there is a
          // tick per prompt, and the band is a few ticks wide.
          const active = computed(() => prompt().messageID === props.activeMessageID);
          const offset = computed(() => {
            const distance = index() - (attention() ?? Number.NaN);
            return Math.abs(distance) < OUTLINE_MAGNIFY_RADIUS ? distance : null;
          });
          const hasAttention = () => offset() === 0;
          const magnification = () => (offset() === null ? 0 : promptTickMagnification(offset()!));
          const resting = () => (active() ? ACTIVE_PILL_WIDTH : RESTING_PILL_WIDTH);
          return (
            // The slot is the pressable itself (two views per tick, not three): same box, same alignment.
            <Pressable
              class="items-start justify-center rounded-(--radius-legacy-2) pl-1"
              style={{ width: CHAT_OUTLINE_RAIL_WIDTH, flexBasis: SLOT_HEIGHT, flexShrink: 1 }}
              focusRing="inside"
              role="tab"
              selected={active()}
              accessibilityLabel={`${index() + 1} of ${props.prompts.length}: ${prompt().preview}`}
              testID={`chat-outline-tick-${prompt().messageID}`}
              onMouseEnter={() => intent.pointAt(index())}
              onFocusIn={() => focusChange(index(), true)}
              onFocusOut={() => focusChange(index(), false)}
              onPress={() => {
                props.onJumpToPrompt(prompt().messageID);
                focusChange(index(), false);
              }}
            >
              <View
                class={`rounded-(--radius-round) transition-all duration-150 ease-out ${hasAttention() ? "bg-foreground" : active() ? "bg-foreground-muted" : "bg-border-accent"}`}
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
                    {prompt().preview}
                  </Text>
                </View>
              </If>
            </Pressable>
          );
        }}
      </Each>
    </View>
  );
}
