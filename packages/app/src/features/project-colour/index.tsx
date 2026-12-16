// One project icon picker for Host settings' project edit sheet and the sidebar row menu's "Project colour…":
// the host palette's 24 colours as swatches in the same identity foreground tones as the host colour picker, plus
// Default (clears the stored colour and image) and Image… (a picked image). Phone first: 44 pt swatches on touch,
// 28 pt on a pointer (the Mac).
import { View } from "nsh";
import {
  errorMessage,
  HOST_COLOR_LABELS,
  HOST_IDENTITY_COLOR_NAMES,
  projectColorName,
  type Core,
  type HostIdentityColorName,
} from "../../core";
import { setProjectColor } from "../../core/ext";
import { reportProjectWrite } from "./outcome";
import { ColorSwatch, controlSizing, cx, Dialog, Icon, Pressable, sizedValue, toast, UiText } from "../../ui";
export { applyPickedProjectImage, PROJECT_ICON_EDGE, PROJECT_ICON_MAX_BYTES, projectIconSvgDataUri } from "./image";

/** A swatch's size: 44 pt on touch, 28 pt on a pointer (the Mac). */
const SWATCH_SIZE = { touch: 44, pointer: 28 };
/** Swatches a row at each sizing: 6 at 44 pt fit a phone's 384 pt sheet, 8 at 28 pt the Mac's card (and 6 fit an iPad). */
const SWATCH_COLUMNS = { touch: 6, pointer: 8 };

/**
 * Applies a picked colour (a host palette name, or null for Default) to the project of that name on every
 * connected host. Offline hosts are skipped; a partial or failed write is reported per machine.
 */
export async function applyProjectColor(
  core: Pick<Core, "hosts">,
  name: string,
  color: HostIdentityColorName | null,
): Promise<boolean> {
  try {
    return reportProjectWrite(await setProjectColor(core, name, color), "colour");
  } catch (error) {
    toast.error(errorMessage(error));
    return false;
  }
}

/** The swatch rows: 6 across at touch sizing, 8 at pointer sizing (24 colours make 4 and 3 rows). */
function swatchRows(): HostIdentityColorName[][] {
  const columns = SWATCH_COLUMNS[controlSizing()];
  const colors = HOST_IDENTITY_COLOR_NAMES as unknown as HostIdentityColorName[];
  const rows: HostIdentityColorName[][] = [];
  for (let index = 0; index < colors.length; index += columns) rows.push(colors.slice(index, index + columns));
  return rows;
}

/** The colour swatches and Default; `value` is the project's current colour (a host palette name) or unset. */
export function ProjectColorPicker(props: {
  value?: string;
  /** Whether the project's current presentation is a picked image (marks Image… selected, not Default). */
  image?: boolean;
  onPick: (color: HostIdentityColorName | null) => void;
  /** Opens the system image picker; omitted where no image choice is offered. */
  onPickImage?: () => void;
  pickingImage?: boolean;
  disabled?: boolean;
  testID?: string;
}) {
  const size = () => sizedValue(SWATCH_SIZE);
  const current = () => projectColorName(props.value);
  const hasImage = () => props.image === true || (typeof props.value === "string" && props.value.startsWith("image@"));
  const isDefault = () => current() === undefined && !hasImage();
  const prefix = () => props.testID ?? "project-colour";
  const swatch = (color: HostIdentityColorName) => (
    <ColorSwatch
      color={color}
      size={size()}
      selected={current() === color}
      label={HOST_COLOR_LABELS[color]}
      testID={`${prefix()}-${color}`}
      disabled={props.disabled}
      onPress={() => props.onPick(color)}
    />
  );
  return (
    <View class="gap-2">
      <Each of={swatchRows()} key={(row) => row.join(":")}>
        {(row) => (
          <View class="w-full flex-row justify-between">
            <Each of={row()} key={(color) => color}>
              {(color) => swatch(color())}
            </Each>
          </View>
        )}
      </Each>
      <View class="flex-row items-center gap-2">
        <Pressable
          role="button"
          accessibilityLabel="Default"
          accessibilityState={{ selected: isDefault() }}
          testID={`${prefix()}-default`}
          disabled={props.disabled}
          class={cx(
            "flex-row items-center justify-center rounded-(--radius-control) border-2 px-3",
            isDefault() ? "border-foreground bg-surface2" : "border-border",
          )}
          style={{ height: size() }}
          onPress={() => props.onPick(null)}
        >
          <UiText size="base" weight="book" color={isDefault() ? "foreground" : "foreground-secondary"}>
            Default
          </UiText>
        </Pressable>
        <If when={props.onPickImage}>
          <Pressable
            role="button"
            accessibilityLabel="Image…"
            accessibilityState={{ selected: hasImage() }}
            testID={`${prefix()}-image`}
            disabled={props.disabled || props.pickingImage}
            class={cx(
              "flex-row items-center justify-center gap-1.5 rounded-(--radius-control) border-2 px-3",
              hasImage() ? "border-foreground bg-surface2" : "border-border",
            )}
            style={{ height: size() }}
            onPress={props.onPickImage}
          >
            <Icon name="image" size={sizedValue({ touch: 18, pointer: 14 })} color={hasImage() ? "foreground" : "foreground-secondary"} />
            <UiText size="base" weight="book" color={hasImage() ? "foreground" : "foreground-secondary"}>
              Image…
            </UiText>
          </Pressable>
        </If>
      </View>
    </View>
  );
}

/** The row menu's "Project colour…" dialog: the same picker as the edit sheet's Colour row. */
export function ProjectColorDialog(props: {
  name: string;
  value?: string;
  image?: boolean;
  onPick: (color: HostIdentityColorName | null) => void;
  onPickImage?: () => void;
  pickingImage?: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog open fitContent onClose={props.onClose} title="Project colour" subtitle={props.name} maxWidth={440} testID="project-colour-dialog">
      <ProjectColorPicker
        value={props.value}
        image={props.image}
        onPick={props.onPick}
        onPickImage={props.onPickImage}
        pickingImage={props.pickingImage}
        testID="project-colour"
      />
    </Dialog>
  );
}
