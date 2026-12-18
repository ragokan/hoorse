// Tool image tiles load where the timeline mounts them near the viewport. NSH decodes
// the original at the tile's display size and crops it to fill the same 3:2 box.
import { cleanup, effect, Image, signal, View } from "nsh";
import { isCompact } from "../../../app";
import { inlineImageByteLength, MAX_OPENCODE_RESPONSE_BYTES } from "@hoorse/protocol/opencode/tool-attachment";
import { type HostStore, loadStoredOriginal, type StoredOriginal, type ToolImage } from "../../../core/index";
import { Pressable } from "../../../ui/controls/pressable";
import { Spinner } from "../../../ui/controls/spinner";
import { Icon } from "../../../ui/icons/Icon";
import { compactToolImageTile, TOOL_IMAGE_GAP, TOOL_IMAGE_TILE } from "../logic/tool-image-tile";
import { type LightboxImage, useOptionalTimeline } from "../view-state";

type ImageAttachment = Extract<ToolImage, { kind: "image" }>;

function inlineOriginal(uri: string): StoredOriginal {
  return inlineImageByteLength(uri) <= MAX_OPENCODE_RESPONSE_BYTES ? { type: "uri", uri } : { type: "too-large" };
}

/** The lightbox's entry for a tool image. */
export function toolImageOriginal(host: HostStore, image: ToolImage): LightboxImage {
  if (image.kind !== "image") return { name: image.name, original: { type: "failed" } };
  return {
    name: image.name,
    mime: image.mime,
    original: image.uri.startsWith("media:") ? () => loadStoredOriginal(host.api, image.uri, image.mime) : inlineOriginal(image.uri),
  };
}

function TileImage(props: { host: HostStore; image: ImageAttachment }) {
  const source = signal<StoredOriginal | undefined>(undefined);
  effect(() => {
    const { uri, mime } = props.image;
    if (!uri.startsWith("media:")) {
      source.set(inlineOriginal(uri));
      return;
    }
    const controller = new AbortController();
    cleanup(() => controller.abort());
    source.set(undefined);
    void loadStoredOriginal(props.host.api, uri, mime, controller.signal).then((value) => {
      if (!controller.signal.aborted) source.set(value);
    });
  });
  return (
    <>
      {(() => {
        const current = source();
        if (!current) return (
          <View testID="tool-image-thumbnail-loading">
            <Spinner size="small" color="foreground-muted" />
          </View>
        );
        if (current.type !== "uri") return <Icon name="image-off" size={20} color="foreground-muted" />;
        return (
          <Image
            src={current.uri}
            fadeDuration={0}
            style={{ width: "100%", height: "100%", objectFit: "cover" }}
            testID="tool-image-thumbnail"
            onError={() => {
              if (source() === current) source.set({ type: "failed" });
            }}
          />
        );
      })()}
    </>
  );
}

/**
 * `styles.tile`: 132 × 88, radius `md`, a hairline `borderOverPage` (the line as it lands on the page), `surface1`, clipped. The
 * hairline is `StyleSheet.hairlineWidth`, 1 on the web (react-native-web and unistyles both set it so).
 */
const TILE = "shrink-0 items-center justify-center overflow-hidden rounded-(--radius-small) border border-border-over-page bg-surface1";
const TILE_SIZE = { width: TOOL_IMAGE_TILE.width, height: TOOL_IMAGE_TILE.height };
type TileSize = { width: number; height: number };

export function UnavailableTile(props: { name: string | undefined; size: TileSize }) {
  return (
    <View class={TILE} style={props.size} accessibilityLabel={props.name ? `${props.name} unavailable` : "Image unavailable"} testID="tool-image-unavailable">
      <Icon name="image-off" size={20} color="foreground-muted" />
    </View>
  );
}

/**
 * `ImageTile`: a tile that opens the image. Before the host is connected, as when the app paints a transcript it
 * already had, the tile holds its place with the image icon, disabled, and loads once the host is back.
 */
export function ImageTile(props: { host: HostStore; image: ImageAttachment; label: string; size: TileSize; onOpen: () => void }) {
  const connected = () => props.host.connected();
  return (
    <Pressable
      class={`${TILE} hover:opacity-90`}
      style={props.size}
      accessibilityLabel={props.label}
      disabled={!connected()}
      testID="tool-image-tile"
      onPress={props.onOpen}
    >
      <If when={connected()} else={<Icon name="image" size={20} color="foreground-muted" />}>
        <TileImage host={props.host} image={props.image} />
      </If>
    </Pressable>
  );
}

/**
 * `ToolImageGallery`: one call's (or a group's, or a turn's) images as OpenCode desktop shows them, uniform tiles
 * cropped to fill and wrapping onto rows (`styles.gallery`: row, wrap, gap 8, 8 above). Compact layouts size the
 * tiles to fill the column; a column not measured yet, or hidden (0 wide), keeps the last size.
 */
function ToolImageGallery(props: { host: HostStore; attachments: readonly ToolImage[] }) {
  const env = useOptionalTimeline();
  // Starts from the width the last gallery measured: the column is the same for the galleries of a transcript, and tiles that
  // resize after their row's first layout change the row's height, which moves the rows below a row the viewport's top cuts.
  const columnWidth = signal(env ? env.view.galleryColumnWidth() : 0);
  const size = (): TileSize => (isCompact() && columnWidth() > 0 ? compactToolImageTile(columnWidth()) : TILE_SIZE);
  const open = (index: number) =>
    env?.view.openLightbox(
      props.attachments.map((image) => toolImageOriginal(props.host, image)),
      index,
    );
  return (
    <View
      class="mt-2 w-full min-w-0 flex-row flex-wrap"
      style={{ gap: TOOL_IMAGE_GAP }}
      testID="tool-image-gallery"
      onLayout={(event) => {
        const width = event.bounds.size.width;
        if (width > 0 && isCompact()) {
          columnWidth.set(width);
          env?.view.setGalleryColumnWidth(width);
        }
      }}
    >
      {props.attachments.map((attachment, imageIndex) => {
        if (attachment.kind === "unavailable") return <UnavailableTile name={attachment.name} size={size()} />;
        return (
          <ImageTile
            host={props.host}
            image={attachment}
            label={attachment.name ? `Open ${attachment.name}` : `Open tool image ${imageIndex + 1}`}
            size={size()}
            onOpen={() => open(imageIndex)}
          />
        );
      })}
    </View>
  );
}

export function ToolImages(props: { images: readonly ToolImage[] | undefined }) {
  const env = useOptionalTimeline();
  return (
    <If when={env && props.images?.length}>
      <ToolImageGallery host={env!.host} attachments={props.images!} />
    </If>
  );
}
