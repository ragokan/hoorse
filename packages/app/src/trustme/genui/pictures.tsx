// show_image's row (trustme/opencode-plugin/src/show-image.ts): the pictures an agent shows, drawn large in the chat in place
// of the tool row, each opening the timeline's lightbox (Save image, or Share image on phones). The tiles are the tool-image
// strip's (tool-images.tsx), larger: a lone picture keeps its shape from the sizes the tool reported, so its box is right
// before it loads; several are square tiles, two across. Loaded lazily by slot.tsx.
import { signal, View, type JSX } from "nsh";
import { isCompact } from "../../app";
import type { ToolImage } from "../../core";
import { ImageTile, toolImageOriginal, UnavailableTile } from "../../features/timeline/rows/tool-images";
import { useTimeline } from "../../features/timeline/view-state";
import { UiText } from "../../ui";
import type { GenuiSlotProps } from "./contract";

type Size = { width: number; height: number };

const GAP = 8;
/** A lone picture fits in this square (and the column). */
export const PICTURE_MAX = 420;
/** Several pictures: square tiles, two across, at most this wide. */
export const PICTURE_TILE_MAX = 220;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The sizes show_image reported, in the call's order. */
function reportedSizes(metadata: Record<string, unknown> | undefined): (Size | undefined)[] {
  const images = metadata?.images;
  if (!Array.isArray(images)) return [];
  return images.map((entry) =>
    isRecord(entry) && typeof entry.width === "number" && typeof entry.height === "number" && entry.width > 0 && entry.height > 0
      ? { width: entry.width, height: entry.height }
      : undefined,
  );
}

/** A lone picture's box: its own shape, fitted in the column and the PICTURE_MAX square; square when its size is unknown. */
export function pictureBox(natural: Size | undefined, column: number): Size {
  const limit = Math.max(1, Math.min(column, PICTURE_MAX));
  if (!natural) return { width: limit, height: limit };
  const scale = Math.min(limit / natural.width, limit / natural.height);
  return { width: Math.round(natural.width * scale), height: Math.round(natural.height * scale) };
}

/** Each tile's side when several pictures show: two across the column, at most PICTURE_TILE_MAX. */
export function pictureTile(column: number): number {
  return Math.max(1, Math.floor(Math.min((column - GAP) / 2, PICTURE_TILE_MAX)));
}

export function ShownPictures(props: GenuiSlotProps): JSX.Element {
  const env = useTimeline();
  const column = signal(0);
  const images = (): readonly ToolImage[] => props.images ?? [];
  const caption = () => (isRecord(props.args) && typeof props.args.caption === "string" ? props.args.caption.trim() : "");
  // Before the row is measured: the phone column's usual width, or the desktop limit.
  const width = () => column() || (isCompact() ? 340 : PICTURE_MAX);
  const size = (index: number): Size => {
    if (images().length === 1) return pictureBox(reportedSizes(props.metadata)[index], width());
    const side = pictureTile(width());
    return { width: side, height: side };
  };
  const open = (index: number) =>
    env.view.openLightbox(
      images().map((image) => toolImageOriginal(env.host, image)),
      index,
    );
  return (
    <If
      when={props.status !== "failed"}
      else={
        <View class="my-2" testID="trustme-pictures-failed">
          <UiText size="sm" color="foreground-muted">
            This picture could not be shown.
          </UiText>
        </View>
      }
    >
      <If when={images().length > 0}>
        <View
          class="my-2 w-full min-w-0 gap-2"
          testID="trustme-pictures"
          onLayout={(event) => {
            const measured = event.bounds.size.width;
            if (measured > 0) column.set(measured);
          }}
        >
          <View class="flex-row flex-wrap" style={{ gap: GAP }}>
            {images().map((image, index) =>
              image.kind === "unavailable" ? (
                <UnavailableTile name={image.name} size={size(index)} />
              ) : (
                <ImageTile
                  host={env.host}
                  image={image}
                  label={caption() || (image.name ? `Open ${image.name}` : `Open picture ${index + 1}`)}
                  size={size(index)}
                  onOpen={() => open(index)}
                />
              ),
            )}
          </View>
          <If when={caption()}>
            <UiText size="sm" color="foreground-muted" testID="trustme-pictures-caption">
              {caption()}
            </UiText>
          </If>
        </View>
      </If>
    </If>
  );
}