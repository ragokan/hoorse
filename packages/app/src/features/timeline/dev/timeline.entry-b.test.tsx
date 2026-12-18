// Merged from several smaller test files: each former file keeps its tests under its own describe.
// Run: nsh test src/features/timeline/dev/timeline.entry-b.test.tsx
import { describe, expect, open, test, type App } from "nsh/test";
import { TOOL_IMAGE_TILE } from "../logic/tool-image-tile";
import { KNOWN_SESSION_MENTION } from "./samples";
import { inView, openTimeline, textOf } from "./test-support";

const HARBOR = "/Users/demo/code/harbor-api";
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
/**
 * The driver matches the span's raw text, including any U+FFFC padding and the U+2060 that glues it to the text (#5280).
 */
const span = (text: string) => `text:/^\\x{FFFC}?\\x{2060}?${escape(text)}\\x{2060}?\\x{FFFC}?$/`;
async function links(): Promise<App> {
  const app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 1100, height: 900 });
  await app.press("id:nav-links");
  await app.waitFor("id:page-links");
  return app;
}

describe("timeline.links.test", () => {
  // theme.json: accent-bright, foreground, surface2.
  const ACCENT_BRIGHT = "#fce566ff";
  const FOREGROUND = "#e7e7e7ff";
  const SURFACE2 = "#282828ff";

  function opened(app: App) {
    return app.texts().find((text) => text.startsWith("file:")) ?? "";
  }

  test("inline code naming a file is a link in the link color, on the code chip", async () => {
    const app = await links();
    for (const code of ["google-services.json", "backoff.ts", "src/dispatch/backoff.ts:2", `${HARBOR}/package.json`, "https://example.com/docs"]) {
      // The first occurrence: `backoff.ts` reads inside `src/dispatch/backoff.ts:2` too.
      const style = app.spanStyle(`id:assistant-message >> text:/${escape(code)}/ >> nth=0`);
      expect({ code, color: style.color, background: style.backgroundColor }).toEqual({
        code,
        color: ACCENT_BRIGHT,
        background: SURFACE2,
      });
    }
    // Code that names no file (a space, no extension) stays in the text color.
    for (const code of ["npm test", "bun run lint"]) {
      expect(app.spanStyle(`id:assistant-message >> text:${code}`).color).toBe(FOREGROUND);
    }
  });

  test("a file name is looked up in the folder and opens; a missing one says so", async () => {
    const app = await links();
    await app.press(span("backoff.ts"));
    await app.waitUntil(() => opened(app) === `file:${HARBOR}/src/dispatch/backoff.ts`);
    // nth=0: the code span (the prose occurrence below is nth=1).
    await app.press(`${span("src/dispatch/backoff.ts:2")} >> nth=0`);
    await app.waitUntil(() => opened(app) === `file:${HARBOR}/src/dispatch/backoff.ts:2`);
    await app.press(span(`${HARBOR}/package.json`));
    await app.waitUntil(() => opened(app) === `file:${HARBOR}/package.json`);
    await app.press(span("google-services.json"));
    await app.waitFor("text:No file found for google-services.json");
  });

  test("a web address in code opens, and an authored link opens at its line", async () => {
    const app = await links();
    await app.press(span("https://example.com/docs"));
    await app.waitUntil(() => app.openedUrls().includes("https://example.com/docs"));
    await app.press("text:the helper");
    await app.waitUntil(() => opened(app) === `file:${HARBOR}/src/dispatch/backoff.ts:3`);
  });

  test("a prose path and a single-label bare URL are links", async () => {
    const app = await links();
    // The second occurrence is the prose one (the first is the code span above).
    await app.press(`${span("src/dispatch/backoff.ts:2")} >> nth=1`);
    await app.waitUntil(() => opened(app) === `file:${HARBOR}/src/dispatch/backoff.ts:2`);
    await app.press("text:http://localhost:3000/x");
    await app.waitUntil(() => app.openedUrls().includes("http://localhost:3000/x"));
  });

  test("a prose session mention opens its known session", async () => {
    const app = await links();
    await app.press(`text:${KNOWN_SESSION_MENTION}`);
    await app.waitFor(`text:session:${KNOWN_SESSION_MENTION}`);
  });

  test("a missing file title is looked up once the streamed reply settles, and not again on a remount", async () => {
    const app = await links();
    await app.waitFor("text:Missing title lookups: 0");
    for (let step = 1; step <= 4; step++) {
      await app.press("id:dev-link-stream-next");
      await app.waitFor(`text:Stream step ${step}.`);
    }
    const count = () => app.texts().find((text) => text.startsWith("Missing title lookups:"));
    // While the reply streams, its inline code draws as plain text and looks nothing up.
    expect(count()).toBe("Missing title lookups: 0");
    await app.press("id:dev-link-stream-settle");
    await app.waitFor("text:Missing title lookups: 1");
    await app.press("id:nav-markdown");
    await app.waitFor("id:page-markdown");
    await app.press("id:nav-links");
    await app.press("id:dev-link-stream-next");
    await app.waitFor("text:Stream step 1.");
    expect(count()).toBe("Missing title lookups: 1");
  });
});

describe("timeline.link-menu.test", () => {
  const BACKOFF = `${HARBOR}/src/dispatch/backoff.ts`;
  const BUILT_IN = ["Open Link", "Copy Link"];
  const FILE_ITEMS = ["Copy path", "Copy relative path", "Reveal in Finder", "Open in Zed"];
  const FILE_LINK = span("backoff.ts");
  const WEB_LINK = span("https://example.com/docs");
  const launched = (app: App) => app.texts().find((text) => text.startsWith("launched:"))?.slice("launched:".length) ?? "";

  /** The labels of the menu a right click on `selector` opens (left open); null where the app shows none. */
  async function openMenu(app: App, selector: string) {
    await app.rightClick(selector);
    // A host shows the menu a moment after the click.
    await app.waitUntil(() => app.menu() !== null, { timeout: 400 }).catch(() => {});
    return app.menu()?.map((entry) => entry.label) ?? null;
  }

  /** What `openMenu` reads, closed again. */
  async function menuAt(app: App, selector: string) {
    const labels = await openMenu(app, selector);
    if (labels) await app.closeMenu();
    return labels;
  }

  async function choose(app: App, selector: string, label: string) {
    await openMenu(app, selector);
    await app.chooseMenuItem(label);
  }

  /** Right clicks `selector` until its menu has the file actions: a reply's links get them once their view is made. */
  async function armed(app: App, selector = FILE_LINK) {
    const until = Date.now() + 10_000;
    while ((await menuAt(app, selector))?.length !== BUILT_IN.length + FILE_ITEMS.length) {
      if (Date.now() > until) throw new Error(`no file actions in the menu of ${selector}`);
      await app.wait(50);
    }
  }

  test("a reply with file links adds the file actions to its links' menu; plain text keeps the system menu", async () => {
    const app = await links();
    await armed(app);
    const every = [...BUILT_IN, ...FILE_ITEMS];
    expect(await menuAt(app, FILE_LINK)).toEqual(every);
    expect(await menuAt(app, `${span("src/dispatch/backoff.ts:2")} >> nth=1`)).toEqual(every);
    expect(await menuAt(app, "text:the helper")).toEqual(every);
    expect(await menuAt(app, WEB_LINK)).toEqual(every);
    expect(await menuAt(app, "text:/Related session/")).toBeNull();
    app.dispose();
  });

  test("a reply with no file link keeps NSH's two items", async () => {
    const app = await links();
    await armed(app);
    expect(await menuAt(app, "text:the guide")).toEqual(BUILT_IN);
    app.dispose();
  });

  test("the file actions act on the link's file", async () => {
    const app = await links();
    await armed(app);
    await choose(app, FILE_LINK, "Copy path");
    await app.waitUntil(() => app.clipboard() === BACKOFF);
    await choose(app, FILE_LINK, "Copy relative path");
    await app.waitUntil(() => app.clipboard() === "src/dispatch/backoff.ts");
    await choose(app, FILE_LINK, "Reveal in Finder");
    await app.waitUntil(() => launched(app) === `open -R ${BACKOFF}`);
    await choose(app, `${span("src/dispatch/backoff.ts:2")} >> nth=0`, "Open in Zed");
    await app.waitUntil(() => launched(app).endsWith(`|zed ${HARBOR} ${BACKOFF}:2`));
    app.dispose();
  });

  test("a file action chosen on a web link does nothing", async () => {
    const app = await links();
    await armed(app);
    for (const label of FILE_ITEMS) {
      await choose(app, WEB_LINK, label);
    }
    // The choices were heard: a file link's would have copied or launched by now.
    await choose(app, FILE_LINK, "Copy path");
    await app.waitUntil(() => app.clipboard() === BACKOFF);
    expect(launched(app)).toBe("");
    expect(app.shows("text:/No file found|Couldn't/")).toBe(false);
    app.dispose();
  });

  test("a streaming reply's links keep NSH's two items until it settles", async () => {
    const app = await links();
    await app.press("id:dev-link-stream-next");
    await app.waitFor("text:Stream step 1.");
    expect(await menuAt(app, "text:the stream helper")).toEqual(BUILT_IN);
    await app.press("id:dev-link-stream-settle");
    await armed(app, "text:the stream helper");
    app.dispose();
  });

  test("a touch platform's links get no menu (a long press is NSH's, #6030)", async () => {
    const app = await open("./Entry.tsx", { clock: {}, platform: "android", width: 1100, height: 900 });
    await app.press("id:nav-links");
    await app.waitFor("id:page-links");
    await app.wait(300);
    await app.longPress(FILE_LINK);
    expect(app.menu()).toBeNull();
    app.dispose();
  });
});
describe("timeline.markdown.test", () => {
  const MUTED = "#8e8e8eff";

  test("list numbers and bullets are muted, as the mockup draws them", async () => {
    const app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 1100, height: 900 });
    await app.waitFor("id:page-markdown");
    // `listMarker`: the muted foreground on every platform (the browser's own markers would take the text's).
    expect(app.spanStyle("id:page-markdown >> text:1. >> nth=0").color).toBe(MUTED);
    expect(app.spanStyle("id:page-markdown >> text:• >> nth=0").color).toBe(MUTED);
  });

  test("a bullet takes the size of Chromium's disc; items and numbers keep the text's size", async () => {
    const app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 1100, height: 900 });
    await app.waitFor("id:page-markdown");
    const item = app.spanStyle("id:page-markdown >> text:First item");
    // BULLET_GLYPH beside 15.5 px text (where it draws, timeline.bullets.screens.test.tsx checks on a real window).
    expect(item.fontSize).toBe(15.5);
    expect(app.spanStyle("id:page-markdown >> text:• >> nth=0")).toMatchObject({ fontSize: 25, lineHeight: 19 });
    for (const text of ["Nested item", "1.", "Two"]) {
      expect(app.spanStyle(`id:page-markdown >> text:${text} >> nth=0`)).toMatchObject({
        fontSize: item.fontSize,
        lineHeight: item.lineHeight,
      });
    }
  });

  test("weights: text 350, strong 500, table headers and headings 550, code at the code face's 400", async () => {
    const app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 1100, height: 900 });
    await app.waitFor("id:page-markdown");
    const weight = (text: string) => app.spanStyle(`id:page-markdown >> text:${text} >> nth=0`).fontWeight;
    // markdownBodyText's text weight class: the regular 350.
    expect(weight("A paragraph with")).toBe(350);
    expect(weight("emphasis")).toBe(350);
    expect(weight("First item")).toBe(350);
    expect(weight("alpha")).toBe(350);
    // Strong text takes the theme's semibold (500); the headings and table headers stay bold (550).
    expect(weight("strong")).toBe(500);
    expect(weight("Heading one")).toBe(550);
    expect(weight("Heading six")).toBe(550);
    expect(weight("Column")).toBe(550);
    // Code draws at the default SF Mono Regular face's 400.
    expect(weight("inline code")).toBe(400);
    expect(weight("const label")).toBe(400);
  });

  // Inline code draws at the code weight, but in a heading, bold text or a table header it takes the code face's bold (600)
  // (`code-weight.ts`), on every platform.
  const BOLD_CODE = ["head code", "strong code", "linked strong code", "quote code", "th code"];
  const LINK = "#fce566ff";

  for (const platform of ["macos", "ios", "android"] as const) {
    test(`${platform}: inline code in a heading, bold text or a table header takes their weight, elsewhere the code weight`, async () => {
      const app = await open("./Entry.tsx", { clock: {}, platform, width: 1100, height: 900 });
      await app.waitFor("id:markdown-bold-code");
      const style = (text: string) => app.spanStyle(`id:markdown-bold-code >> text:${text} >> nth=0`);
      // The code weight, the regular 400 on every platform; emphasis and body cells keep it.
      for (const text of ["plain code", "em code", "td code"]) expect([text, style(text).fontWeight]).toEqual([text, 400]);
      for (const text of BOLD_CODE) expect([text, style(text).fontWeight]).toEqual([text, 600]);
      // Otherwise the same inline code (the `keyboard` part takes the `code` part's classes): its font, size and fill, in
      // the text's color, or the link's inside a link.
      const look = ({ fontFamily, fontSize, backgroundColor, color }: ReturnType<typeof style>) => ({ fontFamily, fontSize, backgroundColor, color });
      for (const text of BOLD_CODE) {
        expect([text, look(style(text))]).toEqual([text, { ...look(style("plain code")), ...(text === "linked strong code" ? { color: LINK } : {}) }]);
      }
      app.dispose();
    });
  }

  // `<kbd>` tags are dropped before the engine reads the text, so keys read as the text around them:
  // no code font, fill or weight.
  test("<kbd> keys read as the text around them, as the tags are dropped", async () => {
    const app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 1100, height: 900 });
    await app.waitFor("id:markdown-bold-code");
    const style = (text: string) => app.spanStyle(`id:markdown-bold-code >> text:${text} >> nth=0`);
    const look = ({ fontFamily, backgroundColor, fontWeight }: ReturnType<typeof style>) => ({ fontFamily, backgroundColor, fontWeight });
    for (const key of ["Ctrl", "C"]) expect([key, look(style(key))]).toEqual([key, look(style("Keys:"))]);
    expect(look(style("Shift"))).toEqual(look(style("bold")));
    expect(style("Shift").fontWeight).toBe(500);
    app.dispose();
  });

  // HTML in a reply, shown the same way on every platform. `normalizeMarkdownHtml` (which
  // source.ts `prepareMarkdownSource` runs first) turns `<b>`, `<i>`, `<code>`, `<a href>` and `<summary>` into
  // Markdown, block tags and table cells into paragraph breaks and spaces, and drops comments and every other tag, their
  // text staying. The engine reads the rest with raw HTML off (MD4CParser.cpp `MD_FLAG_NOHTMLSPANS`: an inline `<?pi?>`
  // shows as written) and drops HTML blocks (`leaveBlock`).
  const INLINE_TAGS = ["under", "marked", "sup", "sub", "small", "inserted", "spanned", "fonted", "struck", "deleted"];

  for (const platform of ["macos", "ios", "android"] as const) {
    test(`${platform}: HTML is turned into Markdown; other tags go, their text staying`, async () => {
      const app = await open("./Entry.tsx", { clock: {}, platform, width: 1100, height: 900 });
      await app.waitFor("id:markdown-html");
      const style = (text: string) => app.spanStyle(`id:markdown-html >> text:${text} >> nth=0`);
      const look = ({ color, backgroundColor, fontSize, fontWeight, fontFamily, italic, underline, lineThrough }: ReturnType<typeof style>) =>
        ({ color, backgroundColor, fontSize, fontWeight, fontFamily, italic, underline, lineThrough });
      const text = look(style("Inline"));
      for (const word of INLINE_TAGS) expect([word, look(style(word))]).toEqual([word, text]);
      expect(style("html bold").fontWeight).toBe(500);
      expect(style("html italic").italic).toBe(true);
      expect(look(style("html code"))).toEqual(look(app.spanStyle("id:page-markdown >> text:inline code >> nth=0")));
      expect(style("html link").color).toBe(LINK);
      // A block tag is a paragraph break: the heading reads as text; a summary is a bold paragraph.
      expect(look(style("Html heading"))).toEqual(text);
      expect(style("Summary title").fontWeight).toBe(500);
      const texts = app.texts();
      expect(texts.some((value) => value.includes("Details body"))).toBe(true);
      expect(texts.some((value) => value.includes("cell a cell b"))).toBe(true);
      expect(texts.some((value) => value.includes("Literal <?pi?> stays."))).toBe(true);
      expect(texts.filter((value) => value.includes("hidden comment") || value.includes("xml version"))).toEqual([]);
      app.dispose();
    });
  }
});

describe("timeline.reply-images.test", () => {
  async function images(height = 900): Promise<App> {
    const app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 1100, height });
    await app.press("id:nav-images");
    await app.waitFor("id:page-images");
    return app;
  }

  test("a reply image naming a folder file is read from the host and shown", async () => {
    const app = await images();
    // The standalone chart and the inline logo are both the fixture's logo.png.
    await app.waitUntil(() => app.count("id:markdown-image") >= 2);
  });

  test("a reply image the folder does not hold shows its alt as unavailable", async () => {
    const app = await images();
    await app.waitFor("text:Missing chart (unavailable)");
  });

  test("a remote reply image waits behind its Load placeholder until pressed", async () => {
    const app = await images();
    await app.waitFor("id:markdown-image-held");
    const held = app.texts().find((text) => text.includes("Image from example.com"));
    expect(held).toContain("Load");
    expect(app.requests().some((request) => request.url.startsWith("https://example.com/"))).toBe(false);
    await app.press("id:markdown-image-held");
    await app.waitUntil(() => app.count("id:markdown-image-held") === 0);
  });

  test("an HTML image in a reply waits behind Load", async () => {
    const app = await images();
    await app.press("id:dev-html-image");
    await app.waitFor("id:html-image-reply >> id:markdown-image-held");
    expect(app.texts().some((text) => text.includes("Image from html.example.com"))).toBe(true);
    expect(app.count("id:html-image-reply >> id:markdown-image")).toBe(0);
    await app.waitFor("id:streaming-image-reply >> id:markdown-image-held");
    expect(app.count("id:streaming-image-reply >> id:markdown-image")).toBe(0);
    expect(app.requests().some(({ url }) => url.startsWith("https://html.example.com/"))).toBe(false);
  });

  test("an image arriving mid-stream waits behind Load", async () => {
    const app = await images();
    await app.press("id:dev-stream-remote-image");
    await app.waitFor("id:streaming-image-reply >> id:markdown-image-held");
    expect(app.texts().some((text) => text.includes("Image from stream.example.com"))).toBe(true);
    expect(app.count("id:streaming-image-reply >> id:markdown-image")).toBe(0);
    expect(app.requests().some(({ url }) => url.startsWith("https://stream.example.com/"))).toBe(false);
  });

  test("an image inside a link opens the link, not the image", async () => {
    const app = await images();
    await app.press("id:dev-stream-linked-image");
    await app.waitFor("id:streaming-image-reply >> id:markdown-image");
    await app.press("label:Open Linked chart");
    await app.waitUntil(() => app.openedUrls().length > 0);
    expect(app.openedUrls()).toEqual(["https://linked.example.com/chart"]);
    expect(app.count("id:attachment-lightbox-image")).toBe(0);
  });

  test("an image arriving in a block of its own mid-stream uses the thumbnail box", async () => {
    const app = await images();
    await app.press("id:dev-stream-local-image");
    const image = "id:streaming-image-reply >> id:markdown-image";
    await app.waitFor(image);
    const box = app.layout(image)!;
    expect(box.width).toBeLessThanOrEqual(TOOL_IMAGE_TILE.width);
    expect(box.height).toBeLessThanOrEqual(TOOL_IMAGE_TILE.height);
  });

  test("a standalone reply image is a compact thumbnail with the whole aspect visible", async () => {
    const app = await images();
    await app.waitUntil(() => app.count("id:markdown-image") >= 2);
    const image = "id:markdown-image >> nth=0";
    const box = app.layout(image)!;
    expect(box.width).toBeGreaterThan(0);
    expect(box.height).toBeGreaterThan(0);
    expect(box.width).toBeLessThanOrEqual(TOOL_IMAGE_TILE.width);
    expect(box.height).toBeLessThanOrEqual(TOOL_IMAGE_TILE.height);
    // Containment (the whole aspect, not the old cover-cropped banner) is checked where frames draw:
    // src/features/session/dev/thumbs.screens.test.tsx.
  });

  test("consecutive standalone reply images sit side by side in one row", async () => {
    const app = await images(1400);
    await app.waitFor("id:reply-image-row >> id:markdown-image >> nth=1");
    const first = app.layout("id:reply-image-row >> id:markdown-image >> nth=0")!;
    const second = app.layout("id:reply-image-row >> id:markdown-image >> nth=1")!;
    expect(Math.abs(first.y - second.y)).toBeLessThan(1);
    expect(second.x).toBeGreaterThanOrEqual(first.x + first.width);
    expect(first.width).toBeLessThanOrEqual(TOOL_IMAGE_TILE.width);
    expect(second.width).toBeLessThanOrEqual(TOOL_IMAGE_TILE.width);
  });

  test("a reply limits host image reads and concurrent transfers", async () => {
    const app = await images();
    await app.press("id:dev-stream-image-burst");
    const stats = (): { reads: number; active: number; peak: number } =>
      JSON.parse(app.storage()["dev-image-reads"] ?? '{"reads":0,"active":0,"peak":0}');
    await app.waitUntil(() => stats().reads >= 8 && stats().active === 0);
    expect(stats().reads).toBe(8);
    expect(stats().peak).toBeLessThanOrEqual(3);
    await app.waitFor("text:Burst image 11 (unavailable)");
  });

  test("a ready reply image offers Copy Image and Save Image As on right-click", async () => {
    const app = await images();
    await app.waitUntil(() => app.count("id:markdown-image") >= 1);
    await app.rightClick("id:markdown-image >> nth=0");
    await app.waitFor("id:markdown-image-copy");
    await app.waitFor("id:markdown-image-save");
    await app.press("id:markdown-image-copy");
    await app.waitUntil(() => app.count("id:markdown-image-copy") === 0);
  });

  test("Save Image As names a held image from its bytes", async () => {
    const app = await images();
    await app.waitFor("id:markdown-image");
    await app.rightClick("id:markdown-image >> nth=0");
    await app.press("id:markdown-image-save");
    await app.waitFor("id:download-toast");
    const saved = JSON.parse(app.storage()["dev-image-save"] ?? "{}");
    expect(saved.path).toBe("/fixture/downloads/image.png");
    expect(saved.size).toBeGreaterThan(0);
  });

  test("Save Image As does not re-fetch a remote image", async () => {
    const app = await images(1400);
    await app.waitFor("id:markdown-image-held");
    await app.press("id:markdown-image-held");
    const remoteImage = () =>
      Array.from({ length: app.count("id:markdown-image") }, (_, index) => `id:markdown-image >> nth=${index}`)
        .find((image) => app.accessibility(image)?.name === "Remote chart");
    await app.waitUntil(() => remoteImage() !== undefined);
    await app.rightClick(remoteImage()!);
    await app.waitFor("id:markdown-image-copy");
    expect(app.count("id:markdown-image-save")).toBe(0);
  });

  test("a ready reply image opens in the lightbox", async () => {
    const app = await images();
    await app.waitUntil(() => app.count("id:markdown-image") >= 1);
    await app.press("id:markdown-image >> nth=0");
    await app.waitFor("id:attachment-lightbox-image");
    await app.keyboard.press("escape");
    await app.waitUntil(() => app.count("id:attachment-lightbox-image") === 0);
  });
});

describe("timeline.find.test", () => {
  /** Whether the span `selector` names carries Find's mark (its warning fill). */
  function marked(app: App, selector: string): boolean {
    try {
      return !!app.spanStyle(selector).backgroundColor;
    } catch {
      return false;
    }
  }

  const MEDIA_LAST_PROMPT = "Write the changelog entry.";
  const FIRST_PROMPT = "Capture the dashboard screenshots and check the jitter chart.";
  const FIRST_REPLY = "/^Here are the dashboard screenshots/";

  test("Find typed before the initial history loads waits, then shows matches without retyping", async () => {
    const app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 1100, height: 900 });
    await app.press("id:dev-slow-history");
    await app.press("id:nav-timeline");
    await app.waitFor("id:agent-stream-list");
    // The initial page is still in flight (1.5 s of dev latency); Find waits with it.
    await app.keyboard.press("mod+f");
    await app.waitFor("id:chat-find-input");
    await app.type("id:chat-find-input", "loop");
    await app.waitUntil(() => (textOf(app, "id:chat-find-status") ?? "").startsWith("1 of "));
    await app.press("id:dev-slow-history");
  });

  test("Find reports an initial history error instead of no matches", async () => {
    const app = await open("./Entry.tsx", { clock: {},
      platform: "macos",
      width: 1100,
      height: 900,
      storage: { "dev-restore-fixture": "error" },
    });
    await app.press("id:nav-timeline");
    await app.keyboard.press("mod+f");
    await app.type("id:chat-find-input", "loop");
    await app.waitFor("id:chat-find-error");
    await app.waitFor("text:Could not search this chat. Check the host connection and retry.");
  });

  test("⌘F counts the query across the chat and marks the first match", async () => {
    const app = await openTimeline("media", MEDIA_LAST_PROMPT);
    expect(marked(app, `text:${FIRST_PROMPT} >> text:jitter`)).toBe(false);
    await app.keyboard.press("mod+f");
    await app.waitFor("id:chat-find-input");
    // Previous, Next and Close keep their 20 pt Mac frames; their slop is capped to the 4 pt gap.
    for (const icon of ["arrow-up", "arrow-down", "x"]) {
      const button = app.layout(`id:chat-find-${icon}`)!;
      expect([button.width, button.height]).toEqual([20, 20]);
    }
    await app.type("id:chat-find-input", "jitter");
    // User prompts and replies (the code block too); the sub-agent notice is not a prompt.
    await app.waitUntil(() => textOf(app, "id:chat-find-status") === "1 of 10");
    // The first match is the oldest prompt's, marked with the warning fill, and scrolled into view.
    await app.waitUntil(() => marked(app, `text:${FIRST_PROMPT} >> text:jitter`));
    expect(marked(app, `text:${FIRST_PROMPT} >> text:Capture`)).toBe(false);
    expect(inView(app, `text:${FIRST_PROMPT}`)).toBe(true);
  });

  test("Next, Return and Previous move through the matches, wrapping at the ends", async () => {
    const app = await openTimeline("media", MEDIA_LAST_PROMPT);
    await app.keyboard.press("mod+f");
    await app.type("id:chat-find-input", "jitter");
    await app.waitUntil(() => textOf(app, "id:chat-find-status") === "1 of 10");
    // Return in the field goes to the next match and keeps the field focused.
    await app.keyboard.press("enter");
    await app.waitUntil(() => textOf(app, "id:chat-find-status") === "2 of 10");
    // The mark left the prompt for the reply.
    await app.waitUntil(() => marked(app, `text:${FIRST_REPLY} >> text:jitter`));
    expect(marked(app, `text:${FIRST_PROMPT} >> text:jitter`)).toBe(false);
    await app.keyboard.press("enter");
    await app.waitUntil(() => textOf(app, "id:chat-find-status") === "3 of 10");
    // The third is in the reply's code block.
    await app.waitUntil(() => marked(app, "text:/^const delay/ >> text:jitter"));
    await app.press("label:Next match");
    await app.waitUntil(() => textOf(app, "id:chat-find-status") === "4 of 10");
    await app.press("label:Previous match");
    await app.waitUntil(() => textOf(app, "id:chat-find-status") === "3 of 10");
    await app.keyboard.press("mod+shift+g");
    await app.waitUntil(() => textOf(app, "id:chat-find-status") === "2 of 10");
    await app.keyboard.press("mod+shift+g");
    await app.waitUntil(() => textOf(app, "id:chat-find-status") === "1 of 10");
    await app.keyboard.press("mod+shift+g");
    await app.waitUntil(() => textOf(app, "id:chat-find-status") === "10 of 10");
    // The last match is the newest reply's.
    await app.waitUntil(() => marked(app, "text:Done: add the jitter to the fallback path. >> text:jitter"));
    await app.keyboard.press("mod+g");
    await app.waitUntil(() => textOf(app, "id:chat-find-status") === "1 of 10");
  });

  test("a query found only in older pages loads them and shows the match", async () => {
    const app = await openTimeline("timeline", "Finish the loop conversion and run the whole suite.");
    expect(app.shows("How long do we keep delivery logs?")).toBe(false);
    await app.keyboard.press("mod+f");
    await app.type("id:chat-find-input", "delivery logs");
    await app.waitUntil(() => textOf(app, "id:chat-find-status") === "1 of 1", { timeout: 10_000 });
    await app.waitFor("text:How long do we keep delivery logs?");
    await app.waitUntil(() => marked(app, "text:How long do we keep delivery logs? >> text:delivery logs"));
    expect(inView(app, "text:How long do we keep delivery logs?")).toBe(true);
  });

  test("a query with no match says so; Escape closes Find and clears the mark", async () => {
    const app = await openTimeline("media", MEDIA_LAST_PROMPT);
    await app.keyboard.press("mod+f");
    await app.type("id:chat-find-input", "jitter");
    await app.waitUntil(() => marked(app, `text:${FIRST_PROMPT} >> text:jitter`));
    await app.keyboard.press("escape");
    await app.waitUntil(() => app.count("id:chat-find") === 0);
    expect(marked(app, `text:${FIRST_PROMPT} >> text:jitter`)).toBe(false);
    await app.keyboard.press("mod+f");
    await app.clear("id:chat-find-input");
    await app.type("id:chat-find-input", "zebra crossing");
    await app.waitUntil(() => textOf(app, "id:chat-find-status") === "No matches");
    await app.press("label:Close Find");
    await app.waitUntil(() => app.count("id:chat-find") === 0);
  });
});
