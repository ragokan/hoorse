// Tool image tiles load where the timeline mounts them near the viewport. NSH decodes
// the original at the tile's display size and crops it to fill the same 3:2 box.
import { cleanup, effect, Image, signal, untracked, View } from "nsh";
import { isCompact } from "../../../app";
import { inlineImageByteLength, MAX_OPENCODE_RESPONSE_BYTES } from "@hoorse/protocol/opencode/tool-attachment";
import { type HostStore, isStoredMedia, keptOriginal, loadStoredOriginal, type StoredOriginal, type ToolImage } from "../../../core/index";
import { Pressable } from "../../../ui/controls/pressable";
import { Spinner } from "../../../ui/controls/spinner";
import { Icon } from "../../../ui/icons/Icon";
import { compactToolImageTile, TOOL_IMAGE_GAP, TOOL_IMAGE_TILE } from "../logic/tool-image-tile";
import { type LightboxImage, useOptionalTimeline } from "../view-state";

type ImageAttachment = Extract<ToolImage, { kind: "image" }>;

function inlineOriginal(uri: string): StoredOriginal {
  return inlineImageByteLength(uri) <= MAX_OPENCODE_RESPONSE_BYTES ? { type: "uri", uri } : { type: "too-large" };
}

/** The lightbox's entry for an image of the host's: inline, or a stored original read when its page shows. */
export function imageOriginal(host: HostStore, image: { uri: string; mime: string; name?: string }): LightboxImage {
  return {
    name: image.name,
    mime: image.mime,
    original: isStoredMedia(image.uri)
      ? (keptOriginal(image.uri, image.mime) ?? (() => loadStoredOriginal(host.api, image.uri, image.mime)))
      : inlineOriginal(image.uri),
  };
}

/** The lightbox's entry for a tool image. */
export function toolImageOriginal(host: HostStore, image: ToolImage): LightboxImage {
  return image.kind === "image" ? imageOriginal(host, image) : { name: image.name, original: { type: "failed" } };
}

/** What a tile or a thumbnail has to draw: the image, why there is none, or (undefined) a read under way. */
type TileSource = StoredOriginal | { type: "offline" };

/**
 * The image of a tile or a thumbnail: at hand for a data URI or a kept original, else read from the host
 * (`media:<hash>`) once it is connected. A failed read stays until `retry` (a press), never on a timer.
 */
export function createTileImage(host: () => HostStore, image: () => { uri: string; mime: string }) {
  const source = signal<TileSource | undefined>(undefined);
  const attempt = signal(0);
  effect(() => {
    const { uri, mime } = image();
    attempt();
    if (!isStoredMedia(uri)) return source.set(inlineOriginal(uri));
    const held = keptOriginal(uri, mime);
    if (held) return source.set(held);
    if (!host().connected()) return source.set({ type: "offline" });
    let stale = false;
    cleanup(() => (stale = true));
    source.set(undefined);
    void loadStoredOriginal(host().api, uri, mime).then((value) => {
      if (!stale) source.set(value);
    });
  });
  return {
    source,
    failed: () => source.set({ type: "failed" }),
    retry: () => {
      if (untracked(source)?.type === "failed") attempt.set(untracked(attempt) + 1);
    },
  };
}

export function TileImage(props: { tile: ReturnType<typeof createTileImage> }) {
  return (
    <>
      {(() => {
        const current = props.tile.source();
        if (!current) return (
          <View testID="tool-image-thumbnail-loading">
            <Spinner size="small" color="foreground-muted" />
          </View>
        );
        if (current.type === "offline") return (
          <View testID="tool-image-thumbnail-offline">
            <Icon name="image" size={20} color="foreground-muted" />
          </View>
        );
        if (current.type !== "uri") return (
          <View testID="tool-image-thumbnail-failed">
            <Icon name="image-off" size={20} color="foreground-muted" />
          </View>
        );
        return (
          <Image
            src={current.uri}
            fadeDuration={0}
            style={{ width: "100%", height: "100%", objectFit: "cover" }}
            testID="tool-image-thumbnail"
            onError={() => {
              if (untracked(props.tile.source) === current) props.tile.failed();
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
const TILE = "shrink-0 items-center justify-center overflow-hidden rounded-(--radius-well-6) border border-border-over-page bg-surface1";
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
  const tile = createTileImage(() => props.host, () => props.image);
  // A stored original kept in memory still shows and opens while the host is away.
  const stored = () => isStoredMedia(props.image.uri);
  return (
    <Pressable
      class={`${TILE} hover:opacity-90`}
      style={props.size}
      accessibilityLabel={props.label}
      disabled={!connected() && !(stored() && tile.source()?.type === "uri")}
      testID="tool-image-tile"
      onPress={() => {
        tile.retry();
        props.onOpen();
      }}
    >
      <If when={connected() || stored()} else={<Icon name="image" size={20} color="foreground-muted" />}>
        <TileImage tile={tile} />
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
