// The picture picker (settings sheet and new agent dialog): a glyph on one of a few colours, or an uploaded image.
import { View } from "nsh";
import { projectColorName, projectIdentityKey } from "../../../core";
import { pickProjectIcon } from "../../../features/project-colour/image";
import { Button, cx, Icon, Pressable, ProjectIcon, sizedValue, toast, UiText } from "../../../ui";
import { AGENT_COLORS, DEFAULT_APPEARANCE, GLYPH_LABELS, GLYPH_NAMES, glyphDataUri } from "./glyphs";
import type { PictureChoice } from "./draft";

const CELL = { touch: 44, pointer: 32 };

export interface PictureSource {
  name: string;
  /** The agent's picture now: its project icon. */
  current?: { override?: string; color?: string };
  appearance?: { glyph: string; color: string };
}

/** The picture the picker shows: the pick, else what the agent has, else the default glyph. */
export function pictureUri(pick: PictureChoice | null, source: PictureSource): string | undefined {
  if (pick?.kind === "image") return pick.image;
  if (pick?.kind === "glyph") return glyphDataUri(pick.glyph, pick.color);
  return source.current?.override;
}

export function PicturePicker(props: {
  source: PictureSource;
  value: PictureChoice | null;
  onChange: (value: PictureChoice) => void;
  testID: string;
}) {
  const base = () => props.source.appearance ?? DEFAULT_APPEARANCE;
  const glyph = () => (props.value?.kind === "glyph" ? props.value.glyph : base().glyph);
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
        <ProjectIcon
          initial={props.source.name.trim().charAt(0).toUpperCase() || "?"}
          identityKey={projectIdentityKey(props.source.name)}
          color={projectColorName(props.source.current?.color)}
          size={56}
          iconDataUri={pictureUri(props.value, props.source)}
        />
        <Button variant="outline" size="md" onPress={() => void upload()} testID={`${props.testID}-upload`}>
          Upload picture
        </Button>
      </View>
      <View class="flex-row flex-wrap gap-2" testID={`${props.testID}-glyphs`}>
        <Each of={GLYPH_NAMES} key={(name) => name}>
          {(name) => (
            <Pressable
              role="button"
              accessibilityLabel={GLYPH_LABELS[name()] ?? name()}
              accessibilityState={{ selected: props.value?.kind !== "image" && glyph() === name() && props.value !== null }}
              testID={`${props.testID}-glyph-${name()}`}
              class={cx("items-center justify-center rounded-(--radius-control)", props.value?.kind === "glyph" && glyph() === name() ? "bg-surface3" : "hover:bg-surface2")}
              style={{ width: sizedValue(CELL), height: sizedValue(CELL) }}
              onPress={() => props.onChange({ kind: "glyph", glyph: name(), color: color() })}
            >
              <ProjectIcon
                initial={name().charAt(0).toUpperCase()}
                identityKey={name()}
                size={sizedValue({ touch: 32, pointer: 24 })}
                iconDataUri={glyphDataUri(name(), color(), 64)}
              />
            </Pressable>
          )}
        </Each>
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
              onPress={() => props.onChange({ kind: "glyph", glyph: glyph(), color: swatch() })}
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
        Pick an icon and a colour, or upload a picture (up to 64 KB).
      </UiText>
    </View>
  );
}