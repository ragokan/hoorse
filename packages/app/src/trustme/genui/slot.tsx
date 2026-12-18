// The timeline's entry into Trustme's GenUI rendering: tiny and bundled in the main Trustme chunk.
// The renderer (charts, widgets, 36 components, Markdown) is loaded by import() the first time a
// GenUI tool part appears, so nothing of it runs or ships in Hoorse's builds or before first use.
// src/trustme/index.ts imports this file, and ui/tokens.ts imports index.ts to read the Trustme theme while it
// loads: a static import of the UI here would run tokens.ts before index.ts has its value (a crash at start). The
// UI's text, for the failure note, comes by import() too; it is long loaded by the time a card fails.
import { cleanup, effect, signal, View, type JSX } from "nsh";
import type { GenuiBuild, GenuiSlotProps } from "./contract";

type SlotComponent = (props: GenuiSlotProps) => JSX.Element;
type UiText = (typeof import("../../ui"))["UiText"];

const SHOW_IMAGE = "show_image";
let loading: Promise<SlotComponent> | null = null;
let picturesLoading: Promise<SlotComponent> | null = null;
// A loaded component draws at once in every later slot. A slot that started empty each time and grew a moment later
// changed its row's height on every mount, and the timeline mounted the row again: a loop that froze the chat.
const ready = new Map<string, SlotComponent>();
const kindOf = (toolName: string) => (toolName === SHOW_IMAGE ? SHOW_IMAGE : "renderer");
/** The cards' renderer, or show_image's small row, which loads without it. */
function loadComponent(toolName: string): Promise<SlotComponent> {
  if (toolName === SHOW_IMAGE) {
    picturesLoading ??= import("./pictures").then((mod) => mod.ShownPictures);
    return picturesLoading;
  }
  loading ??= import("./renderer").then((mod) => mod.GenuiTool);
  return loading;
}

export function GenuiSlot(props: GenuiSlotProps): JSX.Element {
  const known = ready.get(kindOf(props.toolName));
  const loaded = signal<{ Component: SlotComponent } | null>(known ? { Component: known } : null);
  const failed = signal<{ Text: UiText } | null>(null);
  let disposed = false;
  cleanup(() => {
    disposed = true;
  });
  effect(() => {
    if (loaded() || failed()) return;
    loadComponent(props.toolName).then(
      (Component) => {
        ready.set(kindOf(props.toolName), Component);
        if (!disposed) loaded.set({ Component });
      },
      (error: unknown) => {
        console.warn("Trustme could not load a GenUI card", error);
        void import("../../ui").then(
          (ui) => {
            if (!disposed) failed.set({ Text: ui.UiText });
          },
          (uiError: unknown) => console.warn("Trustme could not load the UI for a failed card", uiError),
        );
      },
    );
  });
  return (
    <If
      when={loaded()}
      else={
        <If when={failed()}>
          {(value) => {
            const Text = value().Text;
            return (
              <View class="my-2" testID="genui-load-failed">
                <Text size="sm" color="foreground-muted">
                  This card could not be shown.
                </Text>
              </View>
            );
          }}
        </If>
      }
    >
      {(value) => {
        const Component = value().Component;
        return (
          <Component
            toolName={props.toolName}
            args={props.args}
            status={props.status}
            itemId={props.itemId}
            messageId={props.messageId}
            error={props.error}
            images={props.images}
            metadata={props.metadata}
          />
        );
      }}
    </If>
  );
}

const UI_TOOLS = new Set(["render_spec", "show_widget", "edit_widget", SHOW_IMAGE]);

export const genuiBuild: GenuiBuild = {
  isTool: (name) => UI_TOOLS.has(name),
  Slot: GenuiSlot,
};
