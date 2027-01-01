// The timeline's Markdown: NSH's TextView styled with a web code block, quote and link, using the library's web
// defaults (react-native-enriched-markdown/lib/module/web/styles.js) where this file leaves a value to it.
import { cleanup, computed, effect, type JSX, openUrl, signal, Text, untracked, View } from "nsh";
import { AlertDialog, TextView, type TextViewBlock, type TextViewContextMenuSelectEvent, type TextViewCustomNode, type TextViewDocument, type TextViewImage, type TextViewImageContext, type TextViewInline, type TextViewMenuItem } from "nsh/base";
import { heavierText, lineHeight } from "../../../ui/text";
import { cx } from "../../../ui/controls/shared";
import { toast } from "../../../ui/controls/toast";
import { hasDesktopOpenBridge, isNative } from "../../../app";
import { showHiddenCharacters } from "@hoorse/protocol/hidden-characters";
import { useOptionalTimeline } from "../view-state";
import { BlockCopyButton, hasFencedCodeBlock, prepareCodeBlocks } from "./code-block";
import { copyToClipboard } from "./copy";
import { classifyLinkTarget, hasQuoteBlocks, shouldConfirmExternalLink, withQuoteNodes, withReplyImageGalleries, type ReplyImageGalleryItem } from "./source";
import { matchCommandLink, type LinkSourceType } from "./command-links";
import { mayRestyleInlineCode, restyleInlineCode } from "./code-weight";
import { engineSource, TextCache } from "./engine-source";
import { linkFileActions, linkMenuItems } from "./link-menu";
import { skillMentionPattern } from "../../composer/logic/skill-mention";
import {
  classifyForResolution,
  collectInlineCodePaths,
  createInlineCodeLinker,
  lookupFileLink,
  lookupFileLinkTitles,
  mayLinkInlineCode,
  UnresolvedFileLinkError,
  type FileLinkTitleAsk,
  type InlinePathTarget,
} from "./file-links";
import { mayHaveProseLinks, proseTextPattern } from "./prose-links";
import { countDocumentMatches, markDocumentOccurrence } from "../find/matches";
import { createReplyImages, ReplyImage, ReplyImageGallery, type ReplyImages } from "./reply-images";
import type { ThumbnailSize } from "../logic/tool-image-tile";
import { typography, partClasses, partStyles } from "./markdown-styles";

const EMPTY_SESSION_IDS: ReadonlySet<string> = new Set();
const NO_STANDALONE_IMAGES: ReadonlySet<string> = new Set();

function sameMembers(before: ReadonlySet<string>, after: ReadonlySet<string>): boolean {
  return before.size === after.size && [...after].every((value) => before.has(value));
}
/** TextView's built-in copy action over each code block ("Copy code", the port's block button label). */
const CODE_BLOCK_ACTIONS = [{ id: "copy", label: "Copy code" }];
/** A quote is a bare rule with its text 12 in: 2 above and below, nothing after. */
const QUOTE_PADDING = { paddingLeft: 12, paddingRight: 0, paddingTop: 2, paddingBottom: 2 };
/** The desktop quote keeps a gutter for the copy control: small frame 20 + glyph inset 12. */
const QUOTE_COPY_GUTTER = 32;

export interface MarkdownProps {
  text: string;
  /**
   * Base size instead of the content size (cards, details); `"compact"` the `compact` step (13, a phone's 14: the answered
   * card's lines); `"note"` the `note` step (the Attention block's message); `"question"` the question card's title (`textRole("question")`: its size, book (400, 450 in the stream), its line).
   */
  compact?: boolean | "compact" | "note" | "question";
  /** Muted text color (`"secondary"`: one step under the text, the answered question's). Compact surfaces only. */
  muted?: boolean | "secondary";
  selectable?: boolean;
  /** No links of its own: file names, paths, session and skill mentions stay text (a choice's label). The engine's `https://` links stay. */
  plain?: boolean;
  /**
   * False: the paths, file names and mentions the text only names stay text, because finding them in a large
   * document blocks the app for seconds. Written links and the web addresses the engine links itself stay.
   */
  proseLinks?: boolean;
  /** The text is still arriving: open syntax at its end shows as closed. */
  streaming?: boolean;
  /** Replaces the default link handling (web links open, file links go to the Files panel). */
  onLinkPress?: (url: string) => void;
  /**
   * The folder a reply's file names resolve in (the session's: `AssistantFileLinkResolverProvider`'s `folderRoot`,
   * which only replies get). Inline code naming one of its files (`google-services.json`, `:12`) is a link, as
   * is inline code with an absolute path or a web address on every surface (source.ts `linkMetadata`).
   */
  folderRoot?: string;
  /** Find in chat's occurrence to highlight in this text (`occurrence` among the text's matches). */
  find?: { query: string; occurrence: number } | null;
  /**
   * Draws each image in TextView's place, quotes and alerts included (`useMarkdownSource`):
   * the caller loads it its own way, as a Files preview reads the document's relative images from the host, and
   * sizes it as `context.inline` says.
   */
  renderImage?: (image: TextViewImage, context: MarkdownImageContext) => JSX.Element;
  /**
   * Scopes this text's held remote images (remote-images.ts): what the reader loaded for one message
   * stays loaded when its cell remounts. Without it, this mount's own key is used.
   */
  imageOccurrenceKey?: string;
  testID?: string;
}

/** What a Markdown `renderImage` gets beside the image. */
export interface MarkdownImageContext extends TextViewImageContext {
  /**
   * In a line of text: `inlineImage`, a square `lineHeight` on a side. Otherwise it stands alone (a paragraph
   * or a table cell of images): a thumbnail tile (the tool-image strip's size, or the compact column's tile)
   * with the whole image contained.
   */
  inline: boolean;
  /** The text's line height (round(size × 1.4), `paragraph.lineHeight`). */
  lineHeight: number;
}

type RenderImage = (image: TextViewImage, context: TextViewImageContext, size?: ThumbnailSize) => JSX.Element;

/** The images in a block of their own: a paragraph or a table cell of nothing but images (linked or not). */
function standaloneImages(blocks: readonly TextViewBlock[], found = new Set<string>()): Set<string> {
  const images = (content: readonly TextViewInline[]) => {
    const sources: string[] = [];
    for (const part of content) {
      if (part.type === "image") sources.push(part.src);
      else if (part.type === "link" && part.content.length > 0 && part.content.every((inner) => inner.type === "image"))
        for (const inner of part.content) sources.push((inner as TextViewImage).src);
      else if (part.type !== "break" && !(part.type === "text" && !part.text.trim())) return;
    }
    for (const source of sources) found.add(source);
  };
  for (const block of blocks) {
    if (block.type === "paragraph") images(block.content);
    else if (block.type === "blockquote" || block.type === "details") standaloneImages(block.children, found);
    else if (block.type === "list") for (const item of block.items) standaloneImages(item.children, found);
    else if (block.type === "table") for (const cell of [...block.head, ...(block.rows ?? []).flat()]) images(cell.content);
    else if (block.type === "custom" && block.children) standaloneImages(block.children, found);
  }
  return found;
}

// TextView reads the reply's HTML (`<kbd>`, `<details>`, tables ...), as reply-html.ts mends it.
const PARSE_OPTIONS = { math: false, alerts: true, html: true, preserveLineBreaks: true } as const;

/** Whether the text may have an image (`![…]` or `<img>`): the cheap test before classifying its images. */
const mayHaveImages = (source: string): boolean => source.includes("![") || /<img\b/i.test(source);

// The engine source (engine-source.ts): that pipeline, memoised per text for recycled cells.

/** Test hook: how many Markdown parses the timeline performed. */
export const markdownWork = { parses: 0 };

function parseTextView(text: string, options: typeof PARSE_OPTIONS): TextViewDocument {
  markdownWork.parses += 1;
  return TextView.parse(text, options);
}

/** The document a (settled) Markdown text renders: quotes and alerts as the port's custom nodes. */
export function parseMarkdownDocument(text: string): TextViewDocument {
  const source = engineSource(text);
  const document = parseTextView(source, PARSE_OPTIONS);
  return hasQuoteBlocks(source) ? withQuoteNodes(document) : document;
}

export interface SettledMarkdown {
  document: TextViewDocument;
  /** The images that stand in a block of their own, read from the same parse. */
  standaloneImages: ReadonlySet<string>;
}

// Settled texts whose parsed document is reused when a recycled cell mounts the same text again (and by
// repeated texts), bounded by entries and by the texts' characters like the engine-source cache. Documents
// are immutable snapshots: the post-passes copy the blocks they change and memoise by block identity.
const settledDocuments = new TextCache<SettledMarkdown>(64, 512_000, (text) => text.length);

/** Parses a settled Markdown text once: its reply post-pass and standalone images share the document. */
export function parseSettledMarkdown(text: string, find = false): SettledMarkdown {
  if (!find) {
    const cached = settledDocuments.get(text);
    if (cached) return cached;
  }
  const source = engineSource(text);
  const document = find ? parseMarkdownDocument(text) : parseTextView(source, PARSE_OPTIONS);
  const parsed = {
    document,
    standaloneImages: mayHaveImages(source) ? standaloneImages(document.blocks) : NO_STANDALONE_IMAGES,
  };
  if (!find) settledDocuments.add(text, parsed);
  return parsed;
}

/** The standalone images of a text: the linked document's own when one exists, else a direct parse. */
export function standaloneImagesOf(
  source: string,
  linked: { standaloneImages: ReadonlySet<string> } | null,
): ReadonlySet<string> {
  if (linked) return linked.standaloneImages;
  return mayHaveImages(source)
    ? standaloneImages(parseTextView(source, PARSE_OPTIONS).blocks)
    : NO_STANDALONE_IMAGES;
}

/** Whether a text may name an image or a session. A streaming text only grows, so each call reads what came since the last. */
export function createTextScan(): (text: string) => { image: boolean; session: boolean } {
  let read = "";
  let holds = { image: false, session: false };
  return (text) => {
    if (!text.startsWith(read)) [read, holds] = ["", { image: false, session: false }];
    // The last characters again: a marker may have arrived in two parts.
    const added = text.slice(Math.max(0, read.length - 4));
    read = text;
    const image = holds.image || mayHaveImages(added);
    const session = holds.session || added.includes("ses_");
    if (image !== holds.image || session !== holds.session) holds = { image, session };
    return holds;
  };
}

/**
 * The text up to the end of its last image's paragraph. Nothing after it changes which images stand alone, so a reply
 * that streams on past its images is not parsed for them again.
 */
export function throughLastImage(source: string): string {
  const last = Math.max(source.lastIndexOf("!["), source.search(/<img\b(?![\s\S]*<img\b)/i));
  if (last < 0) return "";
  const end = source.slice(last).search(/\n[ \t]*\n/);
  // A `[name]: address` below may be the image's own.
  if (end < 0 || /^ {0,3}\[[^\]\n]+\]:/m.test(source.slice(last + end))) return source;
  return source.slice(0, last + end);
}

/** How often Find in chat's query occurs in the text as it renders. */
export function countMarkdownMatches(text: string, query: string): number {
  return countDocumentMatches(parseMarkdownDocument(text), query);
}

interface DocumentProps {
  compact: boolean | "compact" | "note" | "question";
  muted: boolean | "secondary";
  selectable: boolean;
  /** The quote's text color (`${foreground}cc`) inside quotes and alerts. */
  quoted?: boolean;
  onLinkPress: (url: string) => void;
  renderImage?: RenderImage;
  /** The Mac's link menu: the reply's file actions (link-menu.ts). */
  linkMenu?: LinkMenu;
}

interface LinkMenu {
  items: TextViewMenuItem[];
  select: (event: TextViewContextMenuSelectEvent) => void;
}

/**
 * A quote. On the desktop it has a control that copies its body; iOS and Android
 * draw the library's native blockquote, which has none (`WEB_RENDERERS` is web-only).
 */
function QuoteBlock(props: { node: TextViewCustomNode; document: DocumentProps }) {
  const blocks = () => props.node.children ?? [];
  // The text the quote shows, at press time (a streaming quote copies what it shows now), as plain text.
  const copy = async () => {
    const text = TextView.plainText({ blocks: blocks() }).trim();
    if (!text) return false;
    await copyToClipboard(text);
    return true;
  };
  return (
    <View
      class="group relative border-l-2 border-border-accent"
      style={isNative ? QUOTE_PADDING : { ...QUOTE_PADDING, paddingRight: QUOTE_COPY_GUTTER }}
      testID="markdown-quote"
    >
      {isNative ? null : <BlockCopyButton onCopy={copy} label="Copy quote" />}
      <DocumentView document={{ blocks: blocks() }} {...props.document} quoted />
    </View>
  );
}

function renderCustom(node: TextViewCustomNode, document: DocumentProps) {
  if (node.name === "quote") return <QuoteBlock node={node} document={document} />;
  if (node.name === "reply-image-gallery") {
    const draw = document.renderImage;
    const items = (node.data ?? []) as readonly ReplyImageGalleryItem[];
    if (draw) return <ReplyImageGallery items={items} renderImage={(image, context, size) => draw(image, context, size)} />;
  }
  return node.children ? <DocumentView document={{ blocks: node.children }} {...document} /> : <Text>{node.text ?? ""}</Text>;
}

/** A parsed document (the body of a quote or an alert, or a message with quotes). */
function DocumentView(props: DocumentProps & { document: TextViewDocument }) {
  const heavier = heavierText();
  const t = () => typography(props.compact, props.muted, heavier);
  const classes = () => {
    const parts = partClasses(t(), !props.muted && !props.quoted);
    return props.quoted ? { ...parts, root: cx(parts.root, "text-foreground-secondary") } : parts;
  };
  return (
    <TextView
      document={props.document}
      classes={classes()}
      styles={partStyles(t())}
      selectable={props.selectable}
      codeBlockLanguageLabel={false}
      codeBlockActions={CODE_BLOCK_ACTIONS}
      renderCustom={(node) =>
        renderCustom(node, {
          compact: props.compact,
          muted: props.muted,
          selectable: props.selectable,
          quoted: props.quoted,
          onLinkPress: props.onLinkPress,
          renderImage: props.renderImage,
          linkMenu: props.linkMenu,
        })
      }
      renderImage={props.renderImage}
      onLinkPress={(event) => props.onLinkPress(event.url)}
      contextMenu={props.linkMenu?.items}
      onContextMenuSelect={props.linkMenu?.select}
    />
  );
}

let mountImageOccurrences = 0;

/** All Markdown surfaces of the timeline share this engine and its source adaptation. */
export function Markdown(props: MarkdownProps) {
  const env = useOptionalTimeline();
  // A reply's own images (useMarkdownSource): folder images read from the host, remote ones
  // held until loaded. A caller's renderImage (the Files preview) draws and loads its own instead.
  const mountOccurrence = `markdown-images-${++mountImageOccurrences}`;
  const occurrenceKey = () => props.imageOccurrenceKey ?? mountOccurrence;
  const replyImages = signal<ReplyImages | null>(null);
  // The store belongs to this message even when a streaming image's block is replaced.
  effect(() => replyImages()?.sync());
  cleanup(() => untracked(replyImages)?.dispose());
  const imagesOf = (): ReplyImages => {
    const existing = untracked(replyImages);
    if (existing) return existing;
    const images = createReplyImages({
      host: () => env?.host,
      folderRoot: () => props.folderRoot ?? env?.cwd(),
      occurrenceKey,
    });
    replyImages.set(images);
    return images;
  };
  // A streaming text changes on every reveal frame: it is not kept in the engine-source cache (engine-source.ts).
  const source = computed(() => engineSource(props.text, !!props.streaming));
  const options = () => ({ ...PARSE_OPTIONS, streaming: !!props.streaming });
  // The session's `/command` and `$skill` hints (agent-commands `useAgentCommandHints`), while its chat can write.
  const hints = () => env?.commandHints?.() ?? null;
  // The host's sessions a `ses_` mention may name: the ids this text mentions,
  // kept only when the host holds them.
  const isKnownSession = (id: string): boolean => {
    if (!env || id === env.timeline.sessionID) return false;
    const session = env.host.session(id);
    return !!session && !session.time.archived;
  };
  const scan = createTextScan();
  const holds = computed(() => scan(source()));
  const sessionIDs = computed(() => {
    const matches = holds().session ? source().match(/ses_[A-Za-z0-9]{26}/g) : null;
    return matches ? new Set(matches.filter(isKnownSession)) : EMPTY_SESSION_IDS;
  }, {
    equals: sameMembers,
  });
  // The code spans that link (source.ts `collectInlineCodePaths`): those naming a file, in the reply's folder, a
  // hinted command or skill, or a known session.
  const inlineCodePaths = () => collectInlineCodePaths(source(), props.folderRoot, hints(), sessionIDs());
  // source.ts `linkMetadata`: the hinted skills a reply's prose names (`skillMentionPattern`; null, and no parse, when
  // it names none).
  const mention = () => {
    const current = hints();
    return current ? skillMentionPattern(source(), current.skills) : null;
  };
  const linkBlocks = createInlineCodeLinker();
  const linkFolder = computed(() => props.folderRoot ?? env?.cwd());
  const resolvedTitles = signal<{ folder: string; paths: ReadonlyMap<string, string> } | null>(null);
  const titles = () => {
    const current = resolvedTitles();
    return current?.folder === linkFolder() ? current?.paths : undefined;
  };
  // Quotes and alerts are drawn by the port (custom nodes), linked code is wrapped in links, code in a heading, bold
  // text or a table header takes the code face's bold weight (code-weight.ts), Find's mark is drawn into the parsed document (TextView `highlight` parts, code block ids), and a fence's code blocks are readied for TextView's native frame (prepareCodeBlocks), so such a text is parsed here.
  const linked = computed(() => {
    // A streaming text is drawn by TextView's incremental parser (the direct branch below), so no chunk makes a JS
    // document. A settled text takes the post-pass here: links, quote copy, code-block wrap, restyle and Find marks.
    if (props.streaming || props.plain) return null;
    const folder = linkFolder();
    // Authored path links run through the linker even in a plain paragraph with no inferred links.
    const authored = !!folder && (source().includes("](") || source().includes("]:") || /<a\s[^>]*href/i.test(source()));
    const paths = inlineCodePaths();
    const quotes = hasQuoteBlocks(source());
    const links = mayLinkInlineCode(source(), paths);
    const skillMention = mention();
    // Prose links (linkMetadata's `text` recognition): paths, extended bare URLs, session and skill mentions.
    const prose =
      props.proseLinks !== false && (mayHaveProseLinks(source()) || skillMention)
        ? proseTextPattern(sessionIDs(), skillMention)
        : null;
    const restyle = mayRestyleInlineCode(source());
    // A fence parses here too: only a parsed document can ready its code blocks for the native frame.
    const fences = hasFencedCodeBlock(source()) || /<pre\b/i.test(source());
    // Standalone reply images become thumbnail rows; a caller with its own renderImage (Files preview) keeps its layout.
    const images = !props.renderImage && mayHaveImages(source());
    if (!props.find && !quotes && !links && !prose && !restyle && !fences && !authored && !images) return null;
    const parsed = parseSettledMarkdown(props.text, !!props.find);
    let document = parsed.document;
    if (!props.find && quotes) document = withQuoteNodes(document);
    const result =
      links || prose || authored
        ? { ...linkBlocks(document, paths, prose, folder, titles()), standaloneImages: parsed.standaloneImages }
        : { document, urls: new Set<string>(), authored: new Set<string>(), mentions: new Set<string>(), files: new Set<string>(), standaloneImages: parsed.standaloneImages };
    if (restyle) result.document = restyleInlineCode(result.document);
    if (props.find) result.document = markDocumentOccurrence(result.document, props.find.query, props.find.occurrence).document;
    result.document = prepareCodeBlocks(result.document);
    if (images) result.document = withReplyImageGalleries(result.document);
    return result;
  });
  const parsed = () => linked()?.document ?? null;
  // The branch, not the document: a new parsed document object would rebuild the whole reply (both TextViews).
  const isParsed = computed(() => linked() !== null);
  // The rendered document changes when a link title resolves. A title search only follows changes in the
  // set of links, and shares pending and completed searches with other mounts on the same host.
  const titleLinks = computed(() => {
    const found = linked();
    return found ? { inline: found.urls, authored: found.authored } : null;
  }, {
    equals: (before, after) => before === after ||
      (!!before && !!after && sameMembers(before.inline, after.inline) && sameMembers(before.authored, after.authored)),
  });
  effect(() => {
    const found = titleLinks();
    const folder = linkFolder();
    const host = env?.host;
    if (!found || !folder || !host) return;
    const known = untracked(titles);
    const asks: FileLinkTitleAsk[] = [];
    const ask = (url: string, inlineCode: boolean) => {
      if (known?.has(url)) return;
      const resolution = classifyForResolution({ href: url, text: url, sourceType: inlineCode ? "inline-code" : undefined }, folder);
      if (resolution.kind === "needsLookup") asks.push({ url, resolution });
    };
    for (const url of found.inline) if (!found.authored.has(url)) ask(url, true);
    for (const url of found.authored) ask(url, false);
    cleanup(
      lookupFileLinkTitles(host, folder, asks, (titlesFound) => {
        if (linkFolder() !== folder) return;
        resolvedTitles.set({ folder, paths: new Map([...(titles() ?? []), ...titlesFound]) });
      }),
    );
  });
  const heavier = heavierText();
  const t = () => typography(props.compact ?? false, props.muted ?? false, heavier);
  // A file link opens where the session's path links open (`onOpenFolderFile`), at its lines.
  const openTarget = (target: InlinePathTarget) =>
    env?.openFile?.(target.path, { lineStart: target.lineStart, lineEnd: target.lineEnd });
  // A name the folder may hold is looked up there first (a suffix
  // search for its first file); none, or a failed search, says so. `use` gets the file it found.
  const lookUp = (
    resolution: Extract<ReturnType<typeof classifyForResolution>, { kind: "needsLookup" }>,
    folder: string | undefined,
    use: (target: InlinePathTarget) => void,
  ) => {
    const host = env?.host;
    if (!host) return;
    const find = async (cwd: string, query: string) =>
      host.files.find(cwd, query, { includeFiles: true, includeDirectories: false, matchMode: "suffix", limit: 1 });
    void lookupFileLink(resolution, folder, find).then(
      (target) => {
        // The link's folder changed while the host was asked (`currentConfig`): it goes nowhere.
        if (env?.cwd() === folder) use(target);
      },
      (error: unknown) => {
        if (env?.cwd() !== folder) return;
        if (error instanceof UnresolvedFileLinkError) {
          toast.show(`No file found for ${resolution.token}`, { variant: "error", testID: "assistant-file-link-not-found-toast" });
        } else {
          toast.show(`Couldn't search the folder for ${resolution.token}`, { variant: "error", testID: "assistant-file-link-lookup-failed-toast" });
        }
      },
    );
  };
  /**
   * Where a link goes, as a press and the link menu read it: a known session or a hinted command, else what the
   * classifier places (`resolution`) for how the text wrote the link. Null for a blocked link and an anchor.
   */
  const routeOf = (url: string) => {
    const target = classifyLinkTarget(url);
    if (target.kind === "blocked" || target.kind === "anchor") return null;
    // A code span the text links (`sourceType: "inline-code"`), unless the text links the same target itself.
    const found = linked();
    const inlineCode = !!found && found.urls.has(url) && !found.authored.has(url);
    // A hinted `/command` or `$skill` goes into the composer, not to a file.
    const commandHints = hints();
    const sourceType: LinkSourceType = inlineCode ? "inline-code" : found?.mentions.has(url) && !found.authored.has(url) ? "text" : "markdown";
    // A known session a prose or code mention names opens that session.
    const sessionID = url.replace(/^@session:/, "");
    if (
      sourceType !== "markdown" &&
      /^ses_[A-Za-z0-9]{26}$/.test(sessionID) &&
      isKnownSession(sessionID)
    ) {
      return { kind: "session", sessionID } as const;
    }
    const command = commandHints && matchCommandLink(url, sourceType, commandHints);
    if (command) return { kind: "command", command, hints: commandHints } as const;
    const folder = props.folderRoot ?? env?.cwd();
    const resolution = classifyForResolution(inlineCode ? { href: url, text: url, sourceType: "inline-code" } : { href: url, text: url }, folder);
    return { kind: "link", target, inlineCode, folder, resolution } as const;
  };
  const pressLink = (url: string) => {
    const route = routeOf(url);
    if (!route) return;
    if (route.kind === "session") {
      env?.openSession?.(route.sessionID);
      return;
    }
    if (route.kind === "command") {
      route.hints.insert(route.command);
      return;
    }
    const { target, inlineCode, folder, resolution } = route;
    const open = () => {
      if (props.onLinkPress) props.onLinkPress(url);
      else if (resolution.kind === "external") void openUrl(resolution.url);
      else if (resolution.kind === "file") openTarget(resolution.target);
      else if (resolution.kind === "needsLookup") lookUp(resolution, folder, openTarget);
      // What the classifier doesn't place goes where it went before: a web page, or the path as written.
      else if (target.kind === "web") void openUrl(target.url);
      else env?.openFile?.(target.path);
    };
    // Native asks before a web link whose label hides where it goes.
    if (isNative && !inlineCode && target.kind === "web" && shouldConfirmExternalLink(parseTextView(source(), PARSE_OPTIONS), url)) {
      void AlertDialog.show({
        title: "Open external link?",
        description: showHiddenCharacters(url),
        actions: [
          { id: "cancel", label: "Cancel", role: "cancel" },
          { id: "open", label: "Open" },
        ],
      }).then((result) => {
        if (result.action === "open") open();
      });
      return;
    }
    open();
  };
  // The Mac's link menu (link-menu.ts): a settled reply with a file link adds the file actions to its links' menu. A choice
  // on a link that is no file (a web link, a session) does nothing.
  const hasFileLink = computed(() => hasDesktopOpenBridge() && !!env && !props.onLinkPress && (linked()?.files.size ?? 0) > 0);
  const linkMenu = computed((): LinkMenu | undefined => {
    const folder = linkFolder();
    if (!env || !folder || !hasFileLink()) return undefined;
    const scope = { hostId: env.host.id, folder, sessionId: env.timeline.sessionID };
    return {
      items: linkMenuItems(scope),
      select: ({ id, url }) => {
        const route = url ? routeOf(url) : null;
        if (route?.kind !== "link" || id === "openLink" || id === "copyLink") return;
        const run = (target: InlinePathTarget) => linkFileActions(scope, target).find((action) => action.id === id)?.run();
        if (route.resolution.kind === "file") run(route.resolution.target);
        else if (route.resolution.kind === "needsLookup") lookUp(route.resolution, route.folder, run);
      },
    };
  });
  // The images that stand alone in their block (the layout renderImage gives them). Only a text with image syntax
  // is parsed for them: a text without `![` or `<img` has no image to classify.
  // The equality keeps an image's layout from re-running on a change that leaves the set as it was.
  const imageSource = computed(() => (holds().image ? throughLastImage(source()) : ""));
  const standalone = computed(
    () => standaloneImagesOf(imageSource(), linked()),
    { equals: sameMembers },
  );
  // Install the renderer before giving TextView any source. HTML conversion and newly streamed
  // images must both go through the hold on their first render. Only an image's own layout reads
  // the classification, so changes to the source don't rebuild the surrounding TextView.
  const renderReplyImage = (image: TextViewImage, context: MarkdownImageContext, size?: ThumbnailSize) => (
    <ReplyImage
      image={image}
      context={context}
      images={imagesOf}
      occurrenceKey={occurrenceKey()}
      size={size}
      onLinkPress={pressLink}
    />
  );
  const renderImage: RenderImage = (image, context, size) => {
    const imageContext: MarkdownImageContext = {
      ...context,
      get inline() {
        return size !== undefined ? false : !standalone().has(image.src);
      },
      get lineHeight() {
        return Math.round(t().fontSize * 1.4);
      },
    };
    const draw = props.renderImage;
    if (draw) return draw(image, imageContext);
    if (size !== undefined || imageContext.inline) return renderReplyImage(image, imageContext, size);
    const lineHeight = Math.round(t().fontSize * 1.4);
    return (
      <ReplyImageGallery
        items={[{ image, link: context.link }]}
        renderImage={(item, itemContext, tile) =>
          renderReplyImage(item, { link: itemContext.link, inline: false, lineHeight }, tile)
        }
      />
    );
  };
  // TextView reads every bound prop again when one changes, and the text changes on every reveal frame.
  const textClasses = computed(() => partClasses(t(), !props.muted));
  const textStyles = computed(() => partStyles(t()));
  const textOptions = computed(options, { equals: (a, b) => a.streaming === b.streaming });
  const document = (): DocumentProps => ({
    compact: props.compact ?? false,
    muted: props.muted ?? false,
    selectable: props.selectable ?? true,
    onLinkPress: pressLink,
    renderImage,
  });
  return (
    <View testID={props.testID ?? "markdown"}>
      {isParsed() ? (
        <DocumentView document={parsed()!} {...document()} linkMenu={linkMenu()} />
      ) : (
        <TextView
          markdown={source()}
          options={textOptions()}
          classes={textClasses()}
          styles={textStyles()}
          selectable={props.selectable ?? true}
          codeBlockLanguageLabel={false}
          codeBlockActions={CODE_BLOCK_ACTIONS}
          renderCustom={(node) => renderCustom(node, document())}
          renderImage={renderImage}
          onLinkPress={(event) => pressLink(event.url)}
        />
      )}
    </View>
  );
}
