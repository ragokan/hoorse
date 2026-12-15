// Adapted from Apache-2.0 licensed code; see LICENSE. Covers the markdown preview and image panel,
// the reading frame, the front matter table, links resolved next to the
// document, the document's relative images (their pending box and fallback text), image decoding,
// and the file URL hook (useFileUrl).
import { cleanup, computed, effect, Image, openUrl, signal, untracked, View } from "nsh";
import type { TextViewImage } from "nsh/base";
import { hostReadState, ImageUrl, useCore, type HostStore } from "../../../core";
import { Markdown, type MarkdownImageContext } from "../../timeline";
import {
  isRemoteImageLoaded,
  isRemoteImageSource,
  loadRemoteImage,
  remoteImageHost,
} from "../../timeline/markdown/remote-images";
import { ImageContextMenu } from "../../timeline/markdown/reply-images";
import { cx, monoFont, ScrollArea, UiText, ZoomableImage } from "../../../ui";
import { Pressable } from "../../../ui/controls/pressable";
import { openInSidePanel, type SidePanelScope } from "../../../app";
import type { PanelFile } from "../logic/file-handle";
import { parseMarkdownPreviewDocument } from "../logic/markdown-document";
import { imageMimeType, isLocalImageSource } from "../logic/markdown-images";
import { resolveMarkdownLink } from "../logic/markdown-links";
import { escapeExplorerPath, resolveFilePreviewReadTarget } from "../logic/paths";
import { createFileRead } from "./file-read";
import { FilePanelLoading } from "./loading";

/** An image larger than this isn't read (it would be held in memory as one string): it is unavailable. */
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/** What a document image shows (components/markdown/image-decoding.ts `getMarkdownImageStatus`). */
type DocumentImageState =
  | { status: "pending" }
  | { status: "ready"; url: string; image?: ImageUrl }
  | { status: "held"; host: string }
  | { status: "unavailable" };

const PENDING: DocumentImageState = { status: "pending" };
const UNAVAILABLE: DocumentImageState = { status: "unavailable" };

interface DocumentImages {
  /** The image's state (pending until its read answers). Reactive. */
  state(source: string): DocumentImageState;
  /** Asks for the image the preview draws: read from the host once it is online. */
  want(source: string): void;
  /** The image's bytes don't decode (`decodeFailed`). */
  undecodable(source: string): void;
}

/**
 * The document's relative images (components/markdown/images.ts `useMarkdownSource`, image-source.ts): each one
 * the preview draws is resolved next to the document and read from the host once it is online, then shown from
 * its bytes. One that names no file, isn't an image or is over 4 MiB, or whose read fails while the host is online,
 * is unavailable; a failed read is read again once the host is back, and one still waiting stays pending.
 */
function createDocumentImages(input: { host: () => HostStore | undefined; scope: SidePanelScope; documentPath: string }): DocumentImages {
  const states = signal<ReadonlyMap<string, DocumentImageState>>(new Map());
  const wanted = signal<ReadonlySet<string>>(new Set());
  const requested = new Set<string>();
  const failed = new Set<string>();
  let active = true;
  cleanup(() => {
    active = false;
    for (const state of untracked(states).values()) if (state.status === "ready") state.image?.release();
  });
  // A state that replaces a file's image lets go of that image's URL: the preview is its holder.
  const set = (source: string, state: DocumentImageState) => {
    const previous = untracked(states).get(source);
    states.set(new Map(untracked(states)).set(source, state));
    if (previous?.status === "ready" && previous.image && previous.image !== (state.status === "ready" ? state.image : undefined))
      previous.image.release();
  };
  const load = async (host: HostStore, source: string) => {
    const target = resolveMarkdownLink(source, input.documentPath, input.scope.folder);
    const mimeType = target.kind === "file" ? imageMimeType(target.path) : null;
    const read =
      target.kind === "file" ? resolveFilePreviewReadTarget({ path: escapeExplorerPath(target.path), folderRoot: input.scope.folder }) : null;
    if (!mimeType || !read) return set(source, UNAVAILABLE);
    try {
      const content = await host.files.read(read.cwd, read.path, MAX_IMAGE_BYTES);
      if (!active) return;
      if (content.bytes.length < content.size) return set(source, UNAVAILABLE);
      const image = ImageUrl.create(content.bytes, mimeType);
      set(source, { status: "ready", url: image.url, image });
    } catch {
      if (!active) return;
      failed.add(source);
      // A read the connection ended waits for it; one the online host refused is unavailable (`acquisitionFailed`).
      if (hostReadState(host) === "online") set(source, UNAVAILABLE);
    }
  };
  effect(() => {
    const current = input.host();
    const sources = wanted();
    if (!current || hostReadState(current) !== "online") {
      // The source's query, enabled again with the connection: a failed read is read again.
      for (const source of failed) requested.delete(source);
      failed.clear();
      return;
    }
    untracked(() => {
      for (const source of sources) {
        if (requested.has(source)) continue;
        requested.add(source);
        void load(current, source);
      }
    });
  });
  return {
    state: (source) => states().get(source) ?? PENDING,
    want: (source) => {
      if (!untracked(wanted).has(source)) wanted.set(new Set([...untracked(wanted), source]));
    },
    undecodable: (source) => set(source, UNAVAILABLE),
  };
}

/**
 * One image of the document, drawn in TextView's place (Markdown's `renderImage`): a relative image from its read,
 * a web, `data:` or `blob:` image as it is, in the source's box (styles.ts: `image` alone in its paragraph, the
 * text's width, 320 tall, contained, radius 8; `inlineImage` in a line of text, a square the line's height). While a
 * relative image loads, the box stays empty (source.ts `PENDING_MARKDOWN_IMAGE`); one that can't show says so in the
 * text (`imageFallbackText`: "<alt> (unavailable)").
 */
function DocumentImage(props: {
  image: TextViewImage;
  context: MarkdownImageContext;
  images: DocumentImages;
  occurrenceKey: string;
}) {
  const source = props.image.src;
  const local = isLocalImageSource(source);
  if (local) props.images.want(source);
  const failed = signal(false);
  const state = (): DocumentImageState => {
    if (!local) {
      if (failed()) return UNAVAILABLE;
      // A remote image is not requested until the reader loads it (remote-images.ts).
      if (isRemoteImageSource(source)) {
        const host = remoteImageHost(source);
        if (host === null) return UNAVAILABLE;
        return isRemoteImageLoaded(props.occurrenceKey, source) ? { status: "ready", url: source } : { status: "held", host };
      }
      return /^(data:|blob:)/i.test(source) ? { status: "ready", url: source } : UNAVAILABLE;
    }
    return props.images.state(source);
  };
  const ready = () => {
    const current = state();
    return current.status === "ready" ? current.url : null;
  };
  const box = () => (props.context.inline ? "" : "w-full h-80 rounded-lg");
  const size = () => (props.context.inline ? { width: props.context.lineHeight, height: props.context.lineHeight } : undefined);
  return (
    <If
      when={ready()}
      else={
        <If when={state().status === "held"} else={
          <If when={state().status === "pending"} else={
            // A paragraph's text (the preview's Markdown is at the content size).
            <UiText size="content" leading="content" selectable>
              {`${props.image.alt || "Image"} (unavailable)`}
            </UiText>
          }>
            <View class={box()} style={size()} accessibilityLabel={props.image.alt || undefined} testID="markdown-preview-image-pending" />
          </If>
        }>
          <If when={!props.context.link} else={
            <UiText size="content" leading="content" color="accent-bright" testID="markdown-preview-image-held">
              {`Image from ${(state() as { host: string }).host}`}
            </UiText>
          }>
            <Pressable
              accessibilityLabel={`Image from ${(state() as { host: string }).host} · Load`}
              testID="markdown-preview-image-held"
              onPress={() => loadRemoteImage(props.occurrenceKey, source)}
            >
              <UiText size="content" leading="content" color="accent-bright" class="hover:underline">
                {`Image from ${(state() as { host: string }).host} · Load`}
              </UiText>
            </Pressable>
          </If>
        </If>
      }
    >
      {(url) => (
        <ImageContextMenu url={url() as string}>
          <Image
            src={url()}
            accessibilityLabel={props.image.alt || undefined}
            class={cx(box(), "object-contain")}
            style={size()}
            onError={() => (local ? props.images.undecodable(source) : failed.set(true))}
            testID="markdown-preview-image"
          />
        </ImageContextMenu>
      )}
    </If>
  );
}

/**
 * The rendered Markdown (FileMarkdownPreview): the front matter as a table (keys in the code face on
 * `surface2`), then the body through the app's Markdown renderer, in a reading frame as wide as the
 * content column. A link to a file opens it in the side panel, resolved next to the document, and a
 * link to a line opens Source at that line.
 */
export function MarkdownPreview(props: { text: string; path: string; scope: SidePanelScope }) {
  const core = useCore();
  const document = computed(() => parseMarkdownPreviewDocument(props.text));
  const images = createDocumentImages({ host: () => core.host(props.scope.hostId), scope: props.scope, documentPath: props.path });
  const pressLink = (url: string) => {
    const target = resolveMarkdownLink(url, props.path, props.scope.folder);
    if (target.kind === "web") void openUrl(target.url);
    else if (target.kind === "file")
      openInSidePanel({
        scope: props.scope,
        target: { kind: "file", path: escapeExplorerPath(target.path), lineStart: target.lineStart, lineEnd: target.lineEnd },
      });
  };
  return (
    <ScrollArea class="min-h-0 flex-1" contentClass="w-full px-3 py-4 md:px-4">
      <View class="w-full max-w-(--content-max-width) self-center px-2" testID="markdown-preview-frame">
        <If when={document().frontMatter.length > 0}>
          <View class="mb-6 overflow-hidden rounded-lg border border-border" testID="markdown-front-matter">
            {document().frontMatter.map((row, index) => (
              <View class={index > 0 ? "flex-row items-stretch border-t border-border" : "flex-row items-stretch"}>
                <View class="max-w-[180px] basis-[30%] bg-surface2 px-3 py-2">
                  <UiText color="foreground-muted" mono leading="base" selectable style={{ fontFamily: monoFont().family }}>
                    {row.key}
                  </UiText>
                </View>
                <View class="min-w-0 flex-1 px-3 py-2">
                  <UiText leading="base" selectable>
                    {row.value}
                  </UiText>
                </View>
              </View>
            ))}
          </View>
        </If>
        <Markdown
          text={document().body}
          onLinkPress={pressLink}
          renderImage={(image, context) => (
            <DocumentImage
              image={image}
              context={context}
              images={images}
              occurrenceKey={`${props.scope.hostId}:${props.scope.folder}:${props.path}`}
            />
          )}
          testID="markdown-preview-body"
        />
      </View>
    </ScrollArea>
  );
}

/** The image in a ZoomableImage (ImagePanel), reloaded when it changes on disk. */
export function ImagePreview(props: { file: PanelFile }) {
  const url = createFileRead(props.file, () => props.file.url());
  const loadError = signal<string | null>(null);
  const failure = () => {
    const u = url();
    return u.status === "error" ? u.error : loadError();
  };
  return (
    <If when={url().status !== "loading"} else={<FilePanelLoading />}>
      <If
        when={failure()}
        else={
          <ZoomableImage
            uri={(url() as { value?: string }).value ?? ""}
            class="min-h-0 flex-1"
            onError={(message) => loadError.set(message)}
            testID="image-file-preview"
          />
        }
      >
        <View class="flex-1 items-center justify-center p-4">
          <UiText color="destructive-text" class="text-center">
            {failure()}
          </UiText>
        </View>
      </If>
    </If>
  );
}