// The picture picker (settings sheet and new agent dialog): the colour of the agent's face, or an uploaded image.
import type { AgentIcon as AgentIconView, Appearance } from "@hoorse/protocol/trustme/views";
import { View } from "nsh";
import { pickProjectIcon } from "../../../features/project-colour/image";
import { Button, cx, Icon, Pressable, sizedValue, toast, UiText } from "../../../ui";
import { AgentIcon } from "../icon";
import { AGENT_COLORS, DEFAULT_APPEARANCE } from "./appearance";
import type { PictureChoice } from "./draft";

const CELL = { touch: 44, pointer: 32 };

export interface PictureSource {
  name: string;
  /** The agent's picture now: its project icon. */
  current?: AgentIconView;
  appearance?: Appearance;
}

/** The icon the picker shows: the pick, else what the agent has, else the colour it would get. */
function shownIcon(pick: PictureChoice | null, source: PictureSource): AgentIconView {
  if (pick?.kind === "image") return { override: pick.image };
  if (pick?.kind === "glyph") return { color: pick.color };
  return source.current ?? { color: source.appearance?.color };
}

export function PicturePicker(props: {
  source: PictureSource;
  value: PictureChoice | null;
  onChange: (value: PictureChoice) => void;
  testID: string;
}) {
  const base = () => props.source.appearance ?? DEFAULT_APPEARANCE;
  const color = () => (props.value?.kind === "glyph" ? props.value.color : base().color);
  const upload = async () => {
    try {
      const image = await pickProjectIcon();
      if (image) props.onChange({ kind: "image", image });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not use that picture.");
    }
  };
  return (
    <View class="gap-3" testID={props.testID}>
      <View class="flex-row items-center gap-3">
        <AgentIcon agent={{ name: props.source.name, icon: shownIcon(props.value, props.source) }} size={56} />
        <Button variant="outline" size="md" onPress={() => void upload()} testID={`${props.testID}-upload`}>
          Upload picture
        </Button>
      </View>
      <View class="flex-row flex-wrap gap-2" testID={`${props.testID}-colors`}>
        <Each of={AGENT_COLORS} key={(hex) => hex}>
          {(swatch) => (
            <Pressable
              role="button"
              accessibilityLabel={`Colour ${swatch()}`}
              accessibilityState={{ selected: props.value?.kind === "glyph" && color() === swatch() }}
              testID={`${props.testID}-color-${swatch().slice(1)}`}
              class="items-center justify-center"
              style={{ width: sizedValue(CELL), height: sizedValue(CELL) }}
              onPress={() => props.onChange({ kind: "glyph", glyph: base().glyph, color: swatch() })}
            >
              <View
                class={cx("items-center justify-center rounded-(--radius-control) border", props.value?.kind === "glyph" && color() === swatch() ? "border-2 border-foreground" : "border-border")}
                style={{ width: sizedValue({ touch: 32, pointer: 24 }), height: sizedValue({ touch: 32, pointer: 24 }), backgroundColor: swatch() }}
              >
                <If when={props.value?.kind === "glyph" && color() === swatch()}>
                  <Icon name="check" size={14} color="foreground" />
                </If>
              </View>
            </Pressable>
          )}
        </Each>
      </View>
      <UiText size="sm" color="foreground-muted">
        Pick a colour, or upload a picture (up to 64 KB).
      </UiText>
    </View>
  );
}