// The timeline's entry into Trustme's GenUI rendering: tiny and bundled in the main Trustme chunk.
// The renderer (charts, widgets, 33 components, Markdown) is loaded by import() the first time a
// GenUI tool part appears, so nothing of it runs or ships in Hoorse's builds or before first use.
import { cleanup, effect, signal, View, type JSX } from "nsh";
import { UiText } from "../../ui";
import type { GenuiBuild, GenuiSlotProps } from "./contract";

type Renderer = typeof import("./renderer");

let loading: Promise<Renderer> | null = null;
function loadRenderer(): Promise<Renderer> {
  loading ??= import("./renderer");
  return loading;
}

export function GenuiSlot(props: GenuiSlotProps): JSX.Element {
  const loaded = signal<{ Component: Renderer["GenuiTool"] } | null>(null);
  const failed = signal(false);
  let disposed = false;
  cleanup(() => {
    disposed = true;
  });
  effect(() => {
    if (loaded() || failed()) return;
    loadRenderer().then(
      (mod) => {
        if (!disposed) loaded.set({ Component: mod.GenuiTool });
      },
      () => {
        if (!disposed) failed.set(true);
      },
    );
  });
  return (
    <If
      when={loaded()}
      else={
        <If when={failed()}>
          <View class="my-2" testID="genui-load-failed">
            <UiText size="sm" color="foreground-muted">
              This card could not be shown.
            </UiText>
          </View>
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
          />
        );
      }}
    </If>
  );
}

const UI_TOOLS = new Set(["render_spec", "show_widget", "edit_widget"]);

export const genuiBuild: GenuiBuild = {
  isTool: (name) => UI_TOOLS.has(name),
  Slot: GenuiSlot,
};
