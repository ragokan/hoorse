// Images inside replies: a file image is read from
// the session's folder on the host, held pending while it loads and shown as its alt with
// "(unavailable)" when it cannot; a remote http(s) image waits behind its "Image from <host> · Load"
// placeholder (remote-images.ts) and is requested only when the reader loads it. A ready image opens
// in the timeline lightbox.
import { Clipboard, type JSX, Image, signal, untracked, View } from "nsh";
import type { TextViewImage, TextViewImageContext } from "nsh/base";
import { canDownloadFiles, downloadFile, isCompact, isDesktop, MAX_DOWNLOAD_BYTES } from "../../../app";
import { bytesToBase64, hostReadState, ImageUrl, type HostStore } from "../../../core";
import { detectIconMimeType } from "../../../core/model/project-icon";
import { imageMimeType, isLocalImageSource } from "../../files/logic/markdown-images";
import { resolveFilePreviewReadTarget } from "../../files/logic/paths";
import { ContextMenu, MenuItem, toast } from "../../../ui";
import { Pressable } from "../../../ui/controls/pressable";
import { UiText } from "../../../ui/text";
import { useOptionalTimeline } from "../view-state";
import { isRemoteImageLoaded, isRemoteImageSource, loadRemoteImage, remoteImageHost } from "./remote-images";
import { compactToolImageTile, TOOL_IMAGE_GAP, TOOL_IMAGE_TILE, type ThumbnailSize } from "../logic/tool-image-tile";
import type { ReplyImageGalleryItem } from "./source";

/** An image larger than this is not read (it would be held in memory as one string): it is unavailable. */
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGES_PER_REPLY = 8;
const MAX_CONCURRENT_READS = 3;
/** Keep recycled cells' ready images by both count and the bytes they hold natively. */
const READY_CACHE_LIMIT = 128;
const READY_CACHE_BYTES = 24 * 1024 * 1024;
const queuedReads = new Set<() => Promise<void>>();
let activeReads = 0;

function startImageReads() {
  while (activeReads < MAX_CONCURRENT_READS && queuedReads.size > 0) {
    const read = queuedReads.values().next().value!;
    queuedReads.delete(read);
    activeReads++;
    void read().finally(() => {
      activeReads--;
      startImageReads();
    });
  }
}

export type ReplyImageState = { status: "pending" } | { status: "ready"; url: string; image?: ImageUrl } | { status: "unavailable" };

const PENDING: ReplyImageState = { status: "pending" };
const UNAVAILABLE: ReplyImageState = { status: "unavailable" };

/**
 * Where a reply image reads from (`resolveMarkdownPreviewImageSource` + `resolveAssistantImageSource`):
 * the source as written, resolved in the session's folder, with the type its name carries. Null when
 * it names no image file or no read reaches it.
 */
export function resolveReplyImageReadTarget(
  source: string,
  folderRoot: string | undefined,
): { cwd: string; path: string; mimeType: string } | null {
  if (!isLocalImageSource(source)) return null;
  const trimmed = source.trim();
  let pathPart = trimmed.replace(/[?#].*$/, "");
  if (/^file:\/\//i.test(pathPart)) {
    try {
      pathPart = new URL(pathPart).pathname;
    } catch {
      return null;
    }
  }
  try {
    pathPart = decodeURIComponent(pathPart);
  } catch {
    // Keep the path as written.
  }
  const mimeType = imageMimeType(pathPart);
  if (!mimeType) return null;
  // The shared preview resolver uses the host's home for ~/ and its filesystem root for
  // absolute paths outside the session folder. Relative paths keep the folder's confinement.
  const target = resolveFilePreviewReadTarget({ path: pathPart, folderRoot });
  return target ? { ...target, mimeType } : null;
}

/** A recycled cell's ready image: the cache holds its blob: URL, and each message that shows it holds it too. */
interface CachedImage {
  image: ImageUrl;
  bytes: number;
}
const readyCache = new Map<string, CachedImage>();
let cachedBytes = 0;

function removeReady(key: string): void {
  const entry = readyCache.get(key);
  if (!entry) return;
  cachedBytes -= entry.bytes;
  readyCache.delete(key);
  entry.image.release();
}

/** The cached image for key, now the most recent. The caller that keeps it retains it. */
function cachedReady(key: string): ImageUrl | undefined {
  const entry = readyCache.get(key);
  if (!entry) return undefined;
  readyCache.delete(key);
  readyCache.set(key, entry);
  return entry.image;
}

function cacheReady(key: string, image: ImageUrl, bytes: number): void {
  removeReady(key);
  readyCache.set(key, { image: image.retain(), bytes });
  cachedBytes += bytes;
  while (readyCache.size > READY_CACHE_LIMIT || cachedBytes > READY_CACHE_BYTES) {
    removeReady(readyCache.keys().next().value!);
  }
}

export interface ReplyImages {
  sync(): void;
  dispose(): void;
  /** The image's state (pending until its read answers). Reactive. */
  state(source: string): ReplyImageState;
  /** Asks for the image the reply draws: read from the host once it is online. */
  want(source: string): void;
  /** The image's bytes don't decode. */
  undecodable(source: string): void;
}

/**
 * One message's folder images: each is resolved in the session's folder and read from the host once
 * it is online, then shown from its bytes. A read the connection lost waits for it and is read again
 * when it is back; one the online host refuses, or that is not an image, is unavailable.
 */
export function createReplyImages(input: {
  host: () => HostStore | undefined;
  folderRoot: () => string | undefined;
  occurrenceKey: () => string;
}): ReplyImages {
  const states = signal<ReadonlyMap<string, ReplyImageState>>(new Map());
  const wanted = signal<ReadonlySet<string>>(new Set());
  const requested = new Set<string>();
  const failed = new Set<string>();
  const scheduled = new Set<() => Promise<void>>();
  let active = true;
  // A state that replaces an image lets go of its blob: URL; the message is its holder.
  const set = (source: string, state: ReplyImageState) => {
    const previous = untracked(states).get(source);
    states.set(new Map(untracked(states)).set(source, state));
    if (previous?.status === "ready" && previous.image && previous.image !== (state.status === "ready" ? state.image : undefined))
      previous.image.release();
  };
  const cacheKey = (host: HostStore, source: string) => {
    const target = resolveReplyImageReadTarget(source, input.folderRoot());
    return target ? `${host.id}|${input.occurrenceKey()}|${target.cwd}|${target.path}` : null;
  };
  const load = async (host: HostStore, source: string) => {
    const target = resolveReplyImageReadTarget(source, input.folderRoot());
    if (!target) return set(source, UNAVAILABLE);
    const key = `${host.id}|${input.occurrenceKey()}|${target.cwd}|${target.path}`;
    const hit = cachedReady(key);
    if (hit) return set(source, { status: "ready", url: hit.url, image: hit.retain() });
    try {
      const content = await host.files.read(target.cwd, target.path, MAX_IMAGE_BYTES);
      if (!active) return;
      const mime = content.mime.startsWith("image/") ? content.mime : target.mimeType;
      if (content.bytes.length !== content.size || content.size > MAX_IMAGE_BYTES) {
        return set(source, UNAVAILABLE);
      }
      const image = ImageUrl.create(content.bytes, mime);
      cacheReady(key, image, content.bytes.byteLength);
      set(source, { status: "ready", url: image.url, image });
    } catch {
      if (!active) return;
      // A read the connection ended waits for it; one the online host refused is unavailable.
      if (hostReadState(host) === "online") {
        failed.add(source);
        set(source, UNAVAILABLE);
      } else {
        requested.delete(source);
      }
    }
  };
  const sync = () => {
    const current = input.host();
    const sources = wanted();
    if (!current || hostReadState(current) !== "online") {
      // A failed read is read again once the host is back.
      for (const source of failed) requested.delete(source);
      failed.clear();
      return;
    }
    untracked(() => {
      for (const source of sources) {
        if (requested.has(source)) continue;
        requested.add(source);
        const read = async () => {
          scheduled.delete(read);
          if (hostReadState(current) !== "online") {
            requested.delete(source);
            return;
          }
          await load(current, source);
        };
        scheduled.add(read);
        queuedReads.add(read);
      }
      startImageReads();
    });
  };
  return {
    sync,
    dispose: () => {
      active = false;
      for (const read of scheduled) queuedReads.delete(read);
      scheduled.clear();
      for (const state of untracked(states).values()) if (state.status === "ready") state.image?.release();
    },
    state: (source) => {
      const known = states().get(source);
      if (known?.status === "ready" || known?.status === "unavailable") return known;
      if (!wanted().has(source)) return UNAVAILABLE;
      const host = input.host();
      // Without a host no read can resolve a local file: unavailable.
      if (!host) return UNAVAILABLE;
      const key = cacheKey(host, source);
      const hit = key ? cachedReady(key) : undefined;
      return hit ? { status: "ready", url: hit.url } : known ?? PENDING;
    },
    want: (source) => {
      const sources = untracked(wanted);
      if (sources.has(source) || sources.size >= MAX_IMAGES_PER_REPLY || !resolveReplyImageReadTarget(source, input.folderRoot()))
        return;
      wanted.set(new Set([...sources, source]));
    },
    undecodable: (source) => {
      const host = input.host();
      const key = host ? cacheKey(host, source) : null;
      if (key) removeReady(key);
      set(source, UNAVAILABLE);
    },
  };
}

/** A reply's standalone image is a thumbnail, the tool-image strip's tile size, with the whole image contained. */
function imageBox(inline: boolean) {
  return inline ? "" : "rounded-(--radius-small) border border-border-over-page bg-surface1";
}
function imageSize(context: { inline: boolean; lineHeight: number }, size?: ThumbnailSize) {
  if (context.inline) return { width: context.lineHeight, height: context.lineHeight };
  const tile = size ?? TOOL_IMAGE_TILE;
  return { width: tile.width, height: tile.height, objectFit: "contain" as const };
}

const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/x-icon": "ico",
};

/** The bytes already displayed by a data image, with a filename based on the bytes. */
export function heldImageDownload(url: string): { fileName: string; bytes: Uint8Array } {
  const comma = url.indexOf(",");
  if (!/^data:/i.test(url) || comma < 5) throw new Error("Image bytes are unavailable.");
  const body = url.slice(comma + 1);
  // Percent escapes use at most three characters per encoded character; base64 adds 4:3.
  if (body.length > Math.ceil(MAX_DOWNLOAD_BYTES / 3) * 12)
    throw new Error("Image is too large (max 8 MB).");
  let bytes: Uint8Array;
  if (/;base64$/i.test(url.slice(0, comma))) {
    const encoded = decodeURIComponent(body).replace(/[\t\n\f\r ]/g, "");
    const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
    if (Math.floor(encoded.length * 3 / 4) - padding > MAX_DOWNLOAD_BYTES)
      throw new Error("Image is too large (max 8 MB).");
    const binary = atob(encoded);
    bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  } else {
    // Decode percent-encoded binary octets too; decodeURIComponent requires valid UTF-8.
    const encoded = new TextEncoder().encode(body);
    let length = 0;
    for (let index = 0; index < encoded.length; index++) {
      if (length >= MAX_DOWNLOAD_BYTES) throw new Error("Image is too large (max 8 MB).");
      const byte = encoded[index]!;
      if (byte !== 37) {
        encoded[length++] = byte;
        continue;
      }
      const hex = String.fromCharCode(encoded[index + 1] ?? 0, encoded[index + 2] ?? 0);
      if (!/^[a-f0-9]{2}$/i.test(hex)) throw new Error("Invalid image data.");
      encoded[length++] = Number.parseInt(hex, 16);
      index += 2;
    }
    bytes = encoded.subarray(0, length);
  }
  return imageDownload(bytes);
}

/** The file name of image bytes (by their signature), for Save. */
function imageDownload(bytes: Uint8Array): { fileName: string; bytes: Uint8Array } {
  const mime = detectIconMimeType(bytes);
  const extension = mime && IMAGE_EXTENSIONS[mime];
  if (!extension) throw new Error("Unsupported image data.");
  return { fileName: `image.${extension}`, bytes };
}

/** The image's file name and bytes for Save: a data: image's from its URL, a blob: image's read back from its blob. */
export async function savedImage(url: string): Promise<{ fileName: string; bytes: Uint8Array }> {
  if (!/^blob:/i.test(url)) return heldImageDownload(url);
  const blob = await (await fetch(url)).blob();
  if (blob.size > MAX_DOWNLOAD_BYTES) throw new Error("Image is too large (max 8 MB).");
  return imageDownload(new Uint8Array(await blob.arrayBuffer()));
}

/** A data: URL of the image, which Clipboard.writeImage takes (a blob: URL is read back from its blob). */
async function clipboardUrl(url: string): Promise<string> {
  if (!/^blob:/i.test(url)) return url;
  const blob = await (await fetch(url)).blob();
  return "data:" + blob.type + ";base64," + bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

/**
 * The desktop right-click menu on an image (Copy Image / Save Image As). Desktop only: on touch
 * there is no image menu, and a tap opens the lightbox instead. Save goes to Downloads for the bytes we already hold
 * (data: and blob: URLs); a remote URL never triggers another request for a file that could have changed.
 */
export function ImageContextMenu(props: { url: string; children?: JSX.Element }) {
  if (!isDesktop) return props.children;
  const url = props.url;
  const copy = async () => {
    try {
      await Clipboard.writeImage(await clipboardUrl(url));
    } catch {
      toast.error("Couldn't copy image");
    }
  };
  const save = async () => {
    try {
      const { fileName, bytes } = await savedImage(url);
      await downloadFile({ fileName, read: async () => ({ bytes, size: bytes.byteLength }) });
    } catch {
      toast.error("Couldn't save image");
    }
  };
  return (
    <ContextMenu
      testID="markdown-image-context-menu"
      items={
        <>
          <MenuItem label="Copy Image" icon="copy" testID="markdown-image-copy" onSelect={() => void copy()} />
          {canDownloadFiles() && /^(data|blob):/i.test(url) ? (
            <MenuItem label="Save Image As" icon="download" testID="markdown-image-save" onSelect={() => void save()} />
          ) : null}
        </>
      }
    >
      {props.children as JSX.Element}
    </ContextMenu>
  );
}

function UnavailableImage(props: { alt: string }) {
  return (
    <UiText size="content" leading="content" selectable testID="markdown-image-unavailable">
      {`${props.alt || "Image"} (unavailable)`}
    </UiText>
  );
}

/** A row of standalone reply-image thumbnails, sized like the tool-image strip (132 × 88 wide; three across on phones). */
export function ReplyImageGallery(props: {
  items: readonly ReplyImageGalleryItem[];
  renderImage: (image: TextViewImage, context: TextViewImageContext, size: ThumbnailSize) => JSX.Element;
}) {
  const columnWidth = signal(0);
  const tile = (): ThumbnailSize => (isCompact() && columnWidth() > 0 ? compactToolImageTile(columnWidth()) : TOOL_IMAGE_TILE);
  return (
    <View
      class="w-full min-w-0 flex-row flex-wrap items-start"
      style={{ gap: TOOL_IMAGE_GAP }}
      testID="markdown-image-gallery"
      onLayout={(event) => {
        const width = event.bounds.size.width;
        if (width > 0 && isCompact()) columnWidth.set(width);
      }}
    >
      {props.items.map((item) => props.renderImage(item.image, { link: item.link }, tile()))}
    </View>
  );
}

/**
 * One image of a reply, drawn in TextView's place (Markdown's `renderImage`): a folder image from its
 * host read, a `data:`/`blob:` image as it is, a remote one behind its Load placeholder until the
 * reader loads it. A ready image not in a link opens in the lightbox.
 */
export function ReplyImage(props: {
  image: TextViewImage;
  context: TextViewImageContext & { inline: boolean; lineHeight: number };
  images: () => ReplyImages;
  occurrenceKey: string;
  size?: ThumbnailSize;
  onLinkPress?: (url: string) => void;
}) {
  const env = useOptionalTimeline();
  const source = props.image.src;
  const alt = props.image.alt ?? "";
  const remote = isRemoteImageSource(source);
  const direct = /^(data:|blob:)/i.test(source);
  const images = !remote && !direct ? props.images() : null;
  images?.want(source);
  const failed = signal(false);
  const linked = !!props.context.link;
  const localState = (): ReplyImageState | null => (images?.state(source) ?? null);
  const heldHost = () => (remote ? remoteImageHost(source) : null);
  const held = () => remote && heldHost() !== null && !isRemoteImageLoaded(props.occurrenceKey, source);
  const readyUrl = (): string | null => {
    if (failed()) return null;
    if (remote) return held() || heldHost() === null ? null : source;
    if (direct) return source;
    const state = localState();
    return state?.status === "ready" ? state.url : null;
  };
  const unavailable = (): boolean => {
    if (failed()) return true;
    if (remote) return heldHost() === null;
    if (direct) return false;
    return localState()?.status === "unavailable";
  };
  const pending = () => !remote && !direct && localState()?.status === "pending";
  const onError = () => {
    if (images) images.undecodable(source);
    else failed.set(true);
  };
  const open = (url: string) => env?.view.openLightbox([{ name: alt || undefined, original: { type: "uri", uri: url } }], 0, false);
  const label = () => `Image from ${heldHost() ?? ""} · Load`;
  const boxClass = () => imageBox(props.context.inline);
  const boxStyle = () => imageSize(props.context, props.size);
  const openLink = (url: string) => props.onLinkPress?.(url);
  return (
    <If
      when={readyUrl()}
      else={
        <If
          when={held()}
          else={
            <If when={pending()} else={<UnavailableImage alt={alt} />}>
              <View
                class={boxClass()}
                style={boxStyle()}
                accessibilityLabel={alt || undefined}
                testID="markdown-image-pending"
              />
            </If>
          }
        >
          <If when={linked} else={
            <Pressable
              accessibilityLabel={label()}
              testID="markdown-image-held"
              onPress={() => loadRemoteImage(props.occurrenceKey, source)}
            >
              <UiText size="content" leading="content" color="accent-bright" class="hover:underline">
                {label()}
              </UiText>
            </Pressable>
          }>
            <UiText size="content" leading="content" color="accent-bright" testID="markdown-image-held">
              {`Image from ${heldHost() ?? ""}`}
            </UiText>
          </If>
        </If>
      }
    >
      {(url) =>
        unavailable() ? (
          <UnavailableImage alt={alt} />
        ) : (
          <ImageContextMenu url={url() as string}>
            {linked || !env?.view ? (
              linked && !props.context.inline && props.context.link && props.onLinkPress ? (
                <Pressable accessibilityLabel={alt ? `Open ${alt}` : "Open link"} onPress={() => openLink(props.context.link!.url)}>
                  <Image
                    src={url() as string}
                    accessibilityLabel={alt || undefined}
                    class={boxClass()}
                    style={boxStyle()}
                    onError={onError}
                    testID="markdown-image"
                  />
                </Pressable>
              ) : (
                <Image
                  src={url() as string}
                  accessibilityLabel={alt || undefined}
                  class={boxClass()}
                  style={boxStyle()}
                  onError={onError}
                  testID="markdown-image"
                />
              )
            ) : (
              <Pressable accessibilityLabel={alt ? `Open ${alt}` : "Open image"} onPress={() => open(url() as string)}>
                <Image
                  src={url() as string}
                  accessibilityLabel={alt || undefined}
                  class={boxClass()}
                  style={boxStyle()}
                  onError={onError}
                  testID="markdown-image"
                />
              </Pressable>
            )}
          </ImageContextMenu>
        )
      }
    </If>
  );
}