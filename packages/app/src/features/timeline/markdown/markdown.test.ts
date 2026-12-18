// Each former test file keeps its tests under its own describe.
// Run: nsh test src/features/timeline/markdown/markdown.test.ts
import { expect, test, describe } from "nsh/test";
import { markdownWork, parseMarkdownDocument, parseSettledMarkdown, standaloneImagesOf } from "./markdown";
import { TextView, type TextViewDocument, type TextViewInline } from "nsh/base";
import { skillMentionPattern } from "../../composer/logic/skill-mention";
import { matchCommandLink } from "./command-links";
import type { HostStore } from "../../../core";
import { classifyAssistantFileLink, classifyForResolution, collectInlineCodePaths, createInlineCodeLinker, linkInlineCode, lookupFileLinkTitles, type FileLinkTitleAsk } from "./file-links";
import { engineSource, engineSourceCacheStats, ENGINE_SOURCE_CACHE_LIMIT, ENGINE_SOURCE_CACHE_CHARS } from "./engine-source";
import { dropHtmlBlocks, normalizeMarkdownHtml } from "./normalize-html";
import { doubleSingleTildeStrikethrough } from "./tilde";
import { revealHiddenCode, revealMarkdownForCopy } from "./hidden-code";
import { WEB_STREAM_STRATEGY } from "../logic/stream-strategy";
import { createMarkdownClipboardContent } from "./html";
import { classifyLinkTarget, isBlockedLinkTarget, shouldConfirmExternalLink, withReplyImageGalleries } from "./source";
import type { TextViewBlock } from "nsh/base";
import { hasFencedCodeBlock, prepareCodeBlocks } from "./code-block";
import { mayHaveProseLinks, PROSE_FILE_PATTERN, proseTextPattern, sessionMentionPattern } from "./prose-links";
import { TILDE_ORACLE_CASES } from "./tilde-oracle.fixture";

describe("alert-blocks.test", () => {
  test("an alert is a native blockquote with its kind, and a quote inside it stays a quote node", () => {
    const [block] = parseMarkdownDocument("> [!NOTE]\n> Body\n>\n> > quoted").blocks;
    expect(block).toMatchObject({ type: "blockquote", alert: "note" });
    const inner = (block as { children: unknown[] }).children.at(-1);
    expect(inner).toMatchObject({ type: "custom", name: "quote" });
  });
});

describe("command-links.test", () => {
  const hints = { names: new Set(["review", "compact"]), skills: new Set(["review-skill", "native-skill"]) };

  describe("matchCommandLink", () => {
    test("a /command needs a written link or a code span; a $skill any link", () => {
      expect(matchCommandLink("/review", "markdown", hints)).toBe("/review");
      expect(matchCommandLink("/review", "inline-code", hints)).toBe("/review");
      // Prose is searched for `$skill` only: a `/word` there is text.
      expect(matchCommandLink("/review", "text", hints)).toBe(null);
      expect(matchCommandLink("/review", undefined, hints)).toBe(null);
      for (const sourceType of ["markdown", "inline-code", "text"] as const) expect(matchCommandLink("$native-skill", sourceType, hints)).toBe("$native-skill");
      expect(matchCommandLink("$native-skill", undefined, hints)).toBe(null);
    });

    test("a /skill is no command, a $command no skill, and other links are neither", () => {
      expect(matchCommandLink("/native-skill", "markdown", hints)).toBe(null);
      expect(matchCommandLink("$review", "markdown", hints)).toBe(null);
      expect(matchCommandLink("/missing", "markdown", hints)).toBe(null);
      expect(matchCommandLink("https://example.com/review", "markdown", hints)).toBe(null);
      expect(matchCommandLink("review", "markdown", hints)).toBe(null);
    });
  });

  function linkUrls(document: TextViewDocument): string[] {
    const urls: string[] = [];
    const visit = (inlines: readonly TextViewInline[]) => {
      for (const inline of inlines) {
        if (inline.type === "link") urls.push(inline.url);
        else if (inline.type !== "custom" && "content" in inline && Array.isArray(inline.content)) visit(inline.content);
      }
    };
    for (const block of document.blocks) if (block.type === "paragraph") visit(block.content);
    return urls;
  }

  /** The links a reply gets with the hints: its code spans and, with a pattern, its prose. */
  function links(source: string, skills: ReadonlySet<string>, names: ReadonlySet<string> = new Set()) {
    const paths = collectInlineCodePaths(source, undefined, { names, skills });
    const mention = skillMentionPattern(source, skills);
    const result = linkInlineCode(TextView.parse(source, { math: false, alerts: true }), paths, mention);
    return { urls: linkUrls(result.document), result, mention };
  }

  describe("$skill mentions", () => {
    const review = new Set(["review"]);

    test("links a known skill in prose at a word start and a whole inline code span, not other code", () => {
      const source = "Use $review, ($review) or $other. Not US$review or $reviews: `$review`, `echo $review`.\n\n```\n$review\n```";
      const { urls, result } = links(source, review);
      expect(urls).toEqual(["$review", "$review", "$review"]);
      expect([...result.mentions]).toEqual(["$review"]);
      expect([...result.urls]).toEqual(["$review"]);
      expect(links(source, new Set()).urls).toEqual([]);
    });

    test("names no skill, so no pattern (and no parse), for a reply without one", () => {
      expect(skillMentionPattern("Cost: $5 and $other", review)).toBe(null);
    });

    // OpenCode 2.6.0 names an MCP server's skill `<server>:<skill>`: the colon inside stays in the word.
    test("an MCP skill's <server>:<skill> name is one mention, trailing punctuation trimmed", () => {
      const skills = new Set(["cua-driver:browser"]);
      const { urls, result } = links("Run $cua-driver:browser: then $cua-driver alone.", skills);
      expect(urls).toEqual(["$cua-driver:browser"]);
      expect([...result.mentions]).toEqual(["$cua-driver:browser"]);
    });

    test("a hinted /command links as a code span, never in prose; a /skill in code is a path", () => {
      const source = "[Run review](/review) and `/review`, then `$native-skill`, [Use it]($native-skill) and $native-skill. " +
        "Not `/native-skill`, `echo $native-skill`, US$native-skill, $review or `$review`.";
      const { urls, result } = links(source, new Set(["native-skill"]), new Set(["review"]));
      // `/native-skill` is the absolute path every unknown `/word` in code is.
      expect(urls).toEqual(["/review", "/review", "$native-skill", "$native-skill", "$native-skill", "/native-skill"]);
      expect([...result.authored]).toEqual(["/review", "$native-skill"]);
      expect([...result.mentions]).toEqual(["$native-skill"]);
    });

    test("a mention keeps the prose around it; one touching emphasis's mark is no mention", () => {
      const { result } = links("Try **then $review, or** now", review);
      const paragraph = result.document.blocks[0]!;
      expect(paragraph.type === "paragraph" && paragraph.content).toEqual([
        { type: "text", text: "Try " },
        {
          type: "strong",
          content: [{ type: "text", text: "then " }, { type: "link", url: "$review", content: [{ type: "text", text: "$review" }] }, { type: "text", text: ", or" }],
        },
        { type: "text", text: " now" },
      ]);
      // skillMentionCandidates: a `$` after `*` begins no word, and `*` ends none, in the composer as in a reply.
      expect(links("Try **$review** or **then $review** now", review).urls).toEqual([]);
    });
  });

  test("authored file links keep their resolved path title and respect an authored title", () => {
    const source = '[Path](src/file.ts#L3) [Short name](file.ts) [Label](src/other.ts "Written title")';
    const parsed = TextView.parse(source);
    const { document } = linkInlineCode(parsed, new Set(), null, "/fixture/project", new Map([["file.ts", "src/file.ts"]]));
    const paragraph = document.blocks[0];
    expect(paragraph?.type).toBe("paragraph");
    if (paragraph?.type !== "paragraph") return;
    expect(paragraph.content.flatMap((part) => part.type === "link" ? [part.title] : [])).toEqual([
      "src/file.ts:3",
      "src/file.ts",
      "Written title",
    ]);
  });

  test("the links that name a file are recorded as the classification that titles them finds them", () => {
    const source = "`src/file.ts` `file.ts` `https://example.com/a` [Path](src/other.ts#L3) [Web](https://example.com/b)";
    const parsed = TextView.parse(source);
    const paths = new Set(["src/file.ts", "file.ts"]);
    const { files, urls } = linkInlineCode(parsed, paths, null, "/fixture/project");
    expect([...files].sort()).toEqual(["file.ts", "src/file.ts", "src/other.ts#L3"]);
    expect([...urls].sort()).toEqual(["file.ts", "https://example.com/a", "src/file.ts"]);
    // A name a folder lookup resolved is a file too.
    expect([...linkInlineCode(parsed, paths, null, "/fixture/project", new Map([["file.ts", "src/file.ts"]])).files].sort()).toEqual(["file.ts", "src/file.ts", "src/other.ts#L3"]);
  });

  test("a settled linked block is reused across stream updates until its link context changes", () => {
    const paths = new Set(["src/file.ts"]);
    const link = createInlineCodeLinker();
    const source = TextView.parse("`src/file.ts`\n\nUnfinished.");
    const first = link(source, paths);
    const latest = TextView.parse("Another token.").blocks[0]!;
    const next = { ...source, blocks: [source.blocks[0]!, latest] };
    const second = link(next, new Set(paths));
    expect(second.document.blocks[0]).toBe(first.document.blocks[0]);
    expect([...second.urls]).toEqual(["src/file.ts"]);
    expect(link(next, new Set()).document.blocks[0]).toBe(source.blocks[0]);
  });
});

describe("file-link-titles.test", () => {
  const FOLDER = "/fixture/project";
  const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const file = (index: number) => `src/file-${index}.ts`;

  /** A host whose folder search answers when the test says: `reply(index)` finds file `index`, `fail(index)` finds none. */
  function host() {
    const waiting = new Map<string, (entries: { path: string; kind: "file" | "directory" }[] | Error) => void>();
    const asked: string[] = [];
    const store = {
      files: {
        find: (_cwd: string, query: string) =>
          new Promise<{ path: string; kind: "file" | "directory" }[]>((resolve, reject) => {
            asked.push(query);
            waiting.set(query, (answer) => (answer instanceof Error ? reject(answer) : resolve(answer)));
          }),
      },
    } as unknown as HostStore;
    return {
      store,
      asked,
      reply: (index: number) => waiting.get(file(index))!([{ path: file(index), kind: "file" }]),
      none: (index: number) => waiting.get(file(index))!([]),
      fail: (index: number) => waiting.get(file(index))!(new Error("The host is busy.")),
    };
  }

  /** The reply's inline code naming file `index`, which the folder must be searched for. */
  function ask(index: number): FileLinkTitleAsk {
    const url = `${file(index)}:${index + 1}`;
    const resolution = classifyForResolution({ href: url, text: url, sourceType: "inline-code" }, FOLDER);
    if (resolution.kind !== "needsLookup") throw new Error(`${url} is not searched for`);
    return { url, resolution };
  }
  const asks = (count: number) => Array.from({ length: count }, (_, index) => ask(index));

  test("titles that land within the window come together, and one past it follows on its own", async () => {
    const hosts = host();
    const deliveries: string[][] = [];
    const stop = lookupFileLinkTitles(hosts.store, FOLDER, asks(21), (titles) => deliveries.push([...titles.keys()]), 30);
    await tick();
    for (let index = 0; index < 20; index++) hosts.reply(index);
    await tick(5);
    expect(deliveries).toEqual([]);
    await tick(60);
    expect(deliveries.map((titles) => titles.length)).toEqual([20]);
    hosts.reply(20);
    await tick(5);
    expect(deliveries.map((titles) => titles.length)).toEqual([20, 1]);
    expect(deliveries[1]).toEqual([ask(20).url]);
    stop();
  });

  test("when the last lookup settles the titles come at once, before the window ends", async () => {
    const hosts = host();
    const deliveries: string[][] = [];
    lookupFileLinkTitles(hosts.store, FOLDER, asks(21), (titles) => deliveries.push([...titles.keys()]), 10_000);
    await tick();
    for (let index = 0; index < 21; index++) hosts.reply(index);
    await tick(5);
    expect(deliveries.map((titles) => titles.length)).toEqual([21]);
  });

  test("a reply's links are linked a few times however many titles land: the work grows with the links", async () => {
    // What the reply does with each delivery: it links its document again with the titles so far.
    const work = async (count: number) => {
      const hosts = host();
      const links = asks(count);
      const document = TextView.parse(links.map(({ url }) => `Edit \`${url}\`.`).join("\n\n"));
      const paths = new Set(links.map(({ url }) => url));
      const reads = { count: 0 };
      let deliveries = 0;
      let known = new Map<string, string>();
      const link = () => {
        // Every link the linking looks at reads the titles once.
        class CountedTitles extends Map<string, string> {
          override get(url: string) {
            reads.count++;
            return super.get(url);
          }
        }
        linkInlineCode(document, paths, null, FOLDER, new CountedTitles(known));
      };
      link();
      const landed = new Promise<void>((resolve) => {
        lookupFileLinkTitles(hosts.store, FOLDER, links, (titles) => {
          deliveries++;
          known = new Map([...known, ...titles]);
          link();
          if (known.size === count) resolve();
        }, 50);
      });
      await tick();
      for (let index = 0; index < count; index++) hosts.reply(index);
      await landed;
      return { titleReads: reads.count, deliveries, titles: known.size };
    };
    const small = await work(10);
    const large = await work(60);
    expect([small.titles, large.titles]).toEqual([10, 60]);
    expect(large.deliveries).toBeLessThanOrEqual(2);
    expect(large.titleReads).toBeLessThanOrEqual(small.titleReads * 7);
  });

  test("a lookup that found nothing, or failed, adds no title", async () => {
    const hosts = host();
    const deliveries: string[][] = [];
    lookupFileLinkTitles(hosts.store, FOLDER, asks(4), (titles) => deliveries.push([...titles.keys()]), 30);
    await tick();
    hosts.reply(0);
    hosts.none(1);
    hosts.fail(2);
    hosts.reply(3);
    await tick(60);
    expect(deliveries.flat().sort()).toEqual([ask(0).url, ask(3).url]);
    const none = host();
    const delivered: string[][] = [];
    lookupFileLinkTitles(none.store, FOLDER, asks(2), (titles) => delivered.push([...titles.keys()]), 30);
    await tick();
    none.none(0);
    none.fail(1);
    await tick(60);
    expect(delivered).toEqual([]);
  });

  test("stopping drops what is pending, and the next ask shares the searches already made", async () => {
    const hosts = host();
    const first: string[][] = [];
    const second: string[][] = [];
    const stop = lookupFileLinkTitles(hosts.store, FOLDER, asks(3), (titles) => first.push([...titles.keys()]), 30);
    await tick();
    stop();
    lookupFileLinkTitles(hosts.store, FOLDER, asks(3), (titles) => second.push([...titles.keys()]), 30);
    await tick();
    for (let index = 0; index < 3; index++) hosts.reply(index);
    await tick(60);
    expect(first).toEqual([]);
    expect(second.flat().length).toBe(3);
    expect(hosts.asked.length).toBe(3);
  });
});
describe("engine-source.test", () => {
  const pipeline = (text: string) => doubleSingleTildeStrikethrough(dropHtmlBlocks(normalizeMarkdownHtml(text)));

  const SAMPLES = [
    "Plain text\nacross lines\nwith <b>html</b> and ~one~ and ~~two~~ tildes.",
    "| a | b |\n| - | - |\n| x | y |",
    "<div>\n\n# Heading\n\n- item one\n- item `code`\n\n</div>",
    "\x60\x60\x60ts\nconst soft = \"breaks\";\n\x60\x60\x60\n\nAfter the fence\nmore text.",
  ];

  describe("engineSource", () => {
    test("gives back exactly the pipeline's output, hit or miss", () => {
      for (const text of SAMPLES) {
        expect(engineSource(text)).toBe(pipeline(text));
        // Second read is a hit and must not change a character.
        expect(engineSource(text)).toBe(pipeline(text));
      }
      expect(engineSource("")).toBe(pipeline(""));
      expect(engineSource("")).toBe("");
    });

    test("the cache is bounded and evicts the least recently used", () => {
      const texts = Array.from({ length: ENGINE_SOURCE_CACHE_LIMIT + 16 }, (_, i) => `bounded cache entry ${i}`);
      for (const text of texts) engineSource(text);
      expect(engineSourceCacheStats().size).toBeLessThanOrEqual(ENGINE_SOURCE_CACHE_LIMIT);
      const before = engineSourceCacheStats();
      engineSource(texts[texts.length - 1]!); // most recent: still cached
      engineSource(texts[0]!); // evicted long ago: a miss again
      const after = engineSourceCacheStats();
      expect(after.hits - before.hits).toBe(1);
      expect(after.misses - before.misses).toBe(1);
    });

    // The parser keeps a paragraph's single line breaks (preserveLineBreaks), so the source is not rewritten.
    test("leaves a paragraph's line breaks as written", () => {
      expect(engineSource("first line\nsecond line")).toBe("first line\nsecond line");
      expect(engineSource("- item one\n  continued\n- item two")).toBe("- item one\n  continued\n- item two");
    });

    // Parity guard (holds before and after the preserveLineBreaks change): a soft break reads as a line break.
    test("a paragraph's soft break reads as a line break in the document", () => {
      const document = parseMarkdownDocument("first line\nsecond line");
      expect(TextView.plainText(document)).toBe("first line\nsecond line");
    });
  });
});

describe("engine-source-memory.test", () => {
  const paragraph = (i: number) => `Paragraph ${i}: some prose with \`code\`\nand a line break.\n\n`;

  describe("engineSource memory", () => {
    test("a streaming message keeps nothing and flushes nothing", () => {
      const settled = Array.from({ length: 7 }, (_, i) => `settled message ${i}\nwith two lines`);
      for (const text of settled) engineSource(text);
      const before = engineSourceCacheStats();
      // 60 reveal frames a second: a longer prefix each, more of them than the cache has entries.
      let streaming = "";
      for (let frame = 0; frame < ENGINE_SOURCE_CACHE_LIMIT * 2; frame++) {
        streaming += paragraph(frame % 7);
        engineSource(streaming, true);
      }
      const after = engineSourceCacheStats();
      expect(after.size).toBe(before.size);
      expect(after.chars).toBe(before.chars);
      // The rows scrolling hands back are still there: all hits.
      for (const text of settled) engineSource(text);
      expect(engineSourceCacheStats().hits - after.hits).toBe(settled.length);
      // The streaming message's last text, read again between renders (Find), is not run twice.
      const reads = engineSourceCacheStats();
      engineSource(streaming, true);
      expect(engineSourceCacheStats().misses).toBe(reads.misses);
    });

    test("what it keeps stays within the character budget, whatever the messages' size", () => {
      for (let i = 0; i < 60; i++) engineSource(`${"x".repeat(100_000)} ${i}\nsecond line`);
      expect(engineSourceCacheStats().chars).toBeLessThanOrEqual(ENGINE_SOURCE_CACHE_CHARS);
      for (let i = 0; i < 400; i++) engineSource(`small ${i}\n${"y".repeat(5_000)}`);
      const stats = engineSourceCacheStats();
      expect(stats.chars).toBeLessThanOrEqual(ENGINE_SOURCE_CACHE_CHARS);
      expect(stats.size).toBeLessThanOrEqual(ENGINE_SOURCE_CACHE_LIMIT);
    });

    test("a text too long for a quarter of the budget is not kept and flushes nothing", () => {
      const keep = "kept message\nwith two lines";
      engineSource(keep);
      const huge = `${"z".repeat(ENGINE_SOURCE_CACHE_CHARS / 2)}\nsecond line`;
      engineSource(huge);
      engineSource("another text\nbetween the reads");
      const before = engineSourceCacheStats();
      engineSource(huge); // not kept: read again, it is run again
      expect(engineSourceCacheStats().misses - before.misses).toBe(1);
      engineSource(keep); // and it flushed nothing
      expect(engineSourceCacheStats().hits - before.hits).toBe(1);
    });

    test("a text that settles as the last streaming read had it is kept", () => {
      const text = "final reply\nwith two lines";
      engineSource(text, true); // the last reveal frame
      engineSource(text); // the message completes: same text, no longer streaming
      engineSource("another message\nbetween the reads");
      const before = engineSourceCacheStats();
      engineSource(text); // scrolled back to: a hit, not a miss
      expect(engineSourceCacheStats().misses - before.misses).toBe(0);
    });
  });
});

describe("engine-source-streaming.test", () => {
  const pipeline = (text: string) => doubleSingleTildeStrikethrough(revealHiddenCode(dropHtmlBlocks(normalizeMarkdownHtml(text))));
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const HIDDEN = "\u200B";

  function until(block: (i: number) => string, target: number): string {
    let text = "";
    let i = 0;
    while (text.length < target) text += block(i++);
    return text;
  }

  const plain = (i: number) =>
    [
      `Step ${i + 1}: update \`src/dispatch/step-${i}.ts\` and keep the same shape.`,
      "",
      "```ts",
      `export function load${i}(items: Array<string>): Promise<Map<string, Repo[]>> {`,
      `  return items.map((name) => parse<Repo>(name));`,
      "}",
      "```",
      "",
    ].join("\n") + "\n";

  const html = (i: number) =>
    [
      `Step ${i + 1} with <strong>bold ${i}</strong>, <em>italic</em>, <code>htmlCode${i}</code> and <a href="https://example.com/${i}">a link</a>.`,
      "",
      "<details>",
      `<summary>Details title ${i} with <b>weight</b></summary>`,
      "",
      "```ts",
      `export const token${i} = "a${HIDDEN}b${i}";`,
      "```",
      "",
      `Body ${i} with <u>under</u> text.`,
      "</details>",
      "",
      "<div>",
      `Block div ${i} paragraph.`,
      "</div>",
      "",
    ].join("\n") + "\n";

  const tilde = (i: number) =>
    [
      `Step ${i + 1}: mark ~removed${i}~ in the paragraph, keep ~~already struck~~.`,
      "",
      `\`code ~not struck ${i}~\` stays, and ~~double${i}~~ stays struck.`,
      "",
      "~~~ts",
      `const range${i} = "a ~ b";`,
      "~~~",
      "",
      `Next paragraph with ~single${i}~ again.`,
      "",
    ].join("\n") + "\n";

  describe("streaming engineSource", () => {
    for (const [name, make] of [
      ["plain", plain],
      ["html", html],
      ["tilde", tilde],
    ] as const) {
      test(`byte-identical to the pipeline at every prefix (${name})`, async () => {
        const full = until(make, 6 * 1024);
        for (let end = 40; end <= full.length; end += 40) {
          const prefix = full.slice(0, end);
          expect(engineSource(prefix, true)).toBe(pipeline(prefix));
          await tick();
        }
      }, 300_000);
    }
  });
});

describe("hidden-code.test", () => {
  const ZWSP = "\u200b";
  const MARKER = "<U+200B>";

  test("hidden characters in inline code and fences show as markers on screen", () => {
    expect(revealHiddenCode(`run \`a${ZWSP}b\` now`)).toBe(`run \`a${MARKER}b\` now`);
    expect(revealHiddenCode("```\nconst x = \"" + ZWSP + "\";\n```")).toContain(MARKER);
  });

  test("hidden characters in prose are left as written", () => {
    const text = `plain${ZWSP}prose`;
    expect(revealHiddenCode(text)).toBe(text);
    expect(revealMarkdownForCopy(text)).toBe(text);
  });

  test("the engine source carries the markers, so the reply shows them", () => {
    expect(engineSource(`run \`a${ZWSP}b\` now`)).toContain(MARKER);
  });

  test("Copy turn (revealMarkdownForCopy) over code, link and autolink destinations", () => {
    const cases: [string, string][] = [
      [`run \`a${ZWSP}b\``, `run \`a${MARKER}b\``],
      [`[docs](https://example.com/a${ZWSP}b)`, `[docs](https://example.com/a${MARKER}b)`],
      [`[docs](<https://example.com/a${ZWSP}b>)`, `[docs](<https://example.com/a\\<U+200B\\>b>)`],
      [`[docs][d]\n\n[d]: https://example.com/a${ZWSP}b`, `[docs][d]\n\n[d]: https://example.com/a${MARKER}b`],
      [`see <https://example.com/a${ZWSP}b> now`, `see [https://example.com/a\\<U+200B\\>b](<https://example.com/a\\<U+200B\\>b>) now`],
    ];
    for (const [input, expected] of cases) expect(revealMarkdownForCopy(input)).toBe(expected);
    // Left as written: an unreferenced definition, an image destination, and text with nothing hidden.
    for (const text of [
      `text\n\n[d]: https://example.com/a${ZWSP}b`,
      `![chart](https://example.com/a${ZWSP}b.png)`,
      "run `npm test` and see [docs](https://example.com/a).",
    ]) expect(revealMarkdownForCopy(text)).toBe(text);
  });

  test("Copy turn reveals a definition however a link names it (shortcut, collapsed, other case or spacing, escaped brackets), and not one nothing names", () => {
    const definition = `\n\n[d]: https://example.com/a${ZWSP}b`;
    const shown = `\n\n[d]: https://example.com/a${MARKER}b`;
    for (const use of ["see [d] now", "see [d][] now", "[Docs][D]"]) expect(revealMarkdownForCopy(use + definition)).toBe(use + shown);
    for (const [use, label] of [["[a \\] b]", "[a \\] b]"], ["[a \\[ b]", "[a \\[ b]"], ["[a  B]", "[A b]"]]) {
      const text = `${use}\n\n${label}: https://example.com/a`;
      expect(revealMarkdownForCopy(`${text}${ZWSP}b`)).toBe(`${text}${MARKER}b`);
    }
    const unnamed = `[x][nope]${definition}`;
    expect(revealMarkdownForCopy(unnamed)).toBe(unnamed);
  });

  test("Copy turn: a backslash before a hidden character in a destination is kept as one; a bang before an autolink stays text, whoever escapes it", () => {
    expect(revealMarkdownForCopy(`[x](https://example.com/a\\${ZWSP}b)`)).toBe(`[x](https://example.com/a\\\\${MARKER}b)`);
    // Two backslashes are an escaped backslash already: nothing more is added before the marker.
    expect(revealMarkdownForCopy(`[x](https://example.com/a\\\\${ZWSP}b)`)).toBe(`[x](https://example.com/a\\\\${MARKER}b)`);
    const link = `[https://example.com/a\\<U+200B\\>b](<https://example.com/a\\<U+200B\\>b>)`;
    const url = `<https://example.com/a${ZWSP}b>`;
    expect(revealMarkdownForCopy(`!${url}`)).toBe(`\\!${link}`);
    expect(revealMarkdownForCopy(`\\!${url}`)).toBe(`\\!${link}`);
    expect(revealMarkdownForCopy(`\\\\!${url}`)).toBe(`\\\\\\!${link}`);
  });

  test("the timeline's Copy turn collects the revealed Markdown", () => {
    const text = `run \`a${ZWSP}b\` and see [docs](https://example.com/a${ZWSP}b)`;
    const copied = WEB_STREAM_STRATEGY.collectAssistantResponseContent([
      { kind: "assistant_message", id: "reply", text, timestamp: new Date(0) },
    ], 0);
    expect(copied).toBe(`run \`a${MARKER}b\` and see [docs](https://example.com/a${MARKER}b)`);
  });
});

describe("html.test", () => {
  const html = (markdown: string) => createMarkdownClipboardContent(markdown).html;

  describe("createMarkdownClipboardContent", () => {
    const cases: [string, string, string][] = [
      ["a GFM table with alignment", "| a | b |\n| :- | -: |\n| 1 | 2 |", '<th align="left">a</th>'],
      ["strikethrough", "~~closed~~ and ~kept~", "<p><del>closed</del> and ~kept~</p>"],
      ["a bare URL", "see https://example.com/a?b=1&c=2.", '<a href="https://example.com/a?b=1&amp;c=2">'],
      ["a www link", "www.example.com", '<a href="http://www.example.com">www.example.com</a>'],
      ["no link for a file name", "README.md and example.com", "<p>README.md and example.com</p>"],
      ["a folder file link", "[a.ts](file:///repo/a.ts)", '<a href="file:///repo/a.ts">a.ts</a>'],
      ["an encoded destination", "[r](docs/报告.md)", '<a href="docs/%E6%8A%A5%E5%91%8A.md">r</a>'],
      // micromark keeps a soft line break as a newline; TextView's document has it as a space. HTML shows both as one.
      ["raw HTML as text", "<b>x</b>\n\n<div>\n*y*\n</div>", "<p>&lt;div&gt; <em>y</em> &lt;/div&gt;</p>"],
      ["typography untouched", '"x" -- (c) ...', "<p>&quot;x&quot; -- (c) ...</p>"],
      ["a fence's language", "```ts\nconst a = 1;\n```", '<pre><code class="language-ts">const a = 1;\n</code></pre>'],
      ["an inline image", "![dot](data:image/png;base64,AAAA)", '<img src="data:image/png;base64,AAAA" alt="dot" />'],
      ["a footnote reference as its text", "word[^1]\n\n[^1]: the note", "<p>word[^1]</p>"],
      ["a footnote's text after the body", "word[^1]\n\n[^1]: the note", "<p>[^1]: the note</p>"],
      ["an astral character in a destination", "[x](a/😀.md)", 'href="a/%F0%9F%98%80.md"'],
      ["a destination's own percent escapes, kept once", "[x](a%20b/%E6%8A%A5.md)", 'href="a%20b/%E6%8A%A5.md"'],
      ["a percent that starts no escape, encoded", "[x](a%2/b%.md)", 'href="a%252/b%25.md"'],
    ];
    for (const [name, source, expected] of cases) {
      test(`renders ${name}`, () => {
        const content = createMarkdownClipboardContent(source);
        expect(content.plainText).toBe(source);
        expect(content.html).toContain(expected);
      });
    }

    for (const target of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "vbscript:msgbox", "data:text/html,x", "file:relative"]) {
      test(`drops the ${target} target and keeps the label`, () => {
        expect(html(`go [here](${target}) now`)).toBe('<meta charset="utf-8"><p>go here now</p>');
        expect(html(`![pic](${target})`)).toContain('<img src="" alt="pic" />');
      });
    }
  });

  // Blocks joined by a newline, `<br />`, `<hr />`, tight and loose items, task boxes as text, ragged table rows, lone
  // tildes and `<` outside code, `<…>` autolinks, other schemes kept.
  const MICROMARK: [string, string][] = [
    ["Hello **team**", "<p>Hello <strong>team</strong></p>"],
    ["a  \nb", "<p>a<br />\nb</p>"],
    ["- a\n- b", "<ul>\n<li>a</li>\n<li>b</li>\n</ul>"],
    ["- a\n\n- b", "<ul>\n<li>\n<p>a</p>\n</li>\n<li>\n<p>b</p>\n</li>\n</ul>"],
    ["- a\n  - b\n- c", "<ul>\n<li>a\n<ul>\n<li>b</li>\n</ul>\n</li>\n<li>c</li>\n</ul>"],
    ["- a\n\n  b\n- c", "<ul>\n<li>\n<p>a</p>\n<p>b</p>\n</li>\n<li>\n<p>c</p>\n</li>\n</ul>"],
    ["- ```\n  x\n  ```", "<ul>\n<li>\n<pre><code>x\n</code></pre>\n</li>\n</ul>"],
    ["3. a\n4. b", "<ol start=\"3\">\n<li>a</li>\n<li>b</li>\n</ol>"],
    ["0. a", "<ol start=\"0\">\n<li>a</li>\n</ol>"],
    ["- [ ] a\n- [x] b", "<ul>\n<li>[ ] a</li>\n<li>[x] b</li>\n</ul>"],
    ["- [x] done\n\n- [ ] open", "<ul>\n<li>\n<p>[x] done</p>\n</li>\n<li>\n<p>[ ] open</p>\n</li>\n</ul>"],
    ["```\n```", "<pre><code></code></pre>"],
    ["> a\n>\n> b", "<blockquote>\n<p>a</p>\n<p>b</p>\n</blockquote>"],
    ["| a | b |\n| - | - |\n| 1 |\n| 1 | 2 | 3 |", "<table>\n<thead>\n<tr>\n<th>a</th>\n<th>b</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>1</td>\n<td></td>\n</tr>\n<tr>\n<td>1</td>\n<td>2</td>\n</tr>\n</tbody>\n</table>"],
    ["| a |\n| - |", "<table>\n<thead>\n<tr>\n<th>a</th>\n</tr>\n</thead>\n</table>"],
    ["# h #\n\npara", "<h1>h</h1>\n<p>para</p>"],
    ["[![i](x.png)](http://y)", "<p><a href=\"http://y\"><img src=\"x.png\" alt=\"i\" /></a></p>"],
    ["a\n\n---\n\nb", "<p>a</p>\n<hr />\n<p>b</p>"],
    ["**a** _b_ ***c***", "<p><strong>a</strong> <em>b</em> <em><strong>c</strong></em></p>"],
    ["x ~~~y~~~", "<p>x ~~~y~~~</p>"],
    ["`code`\n\n    ind\n\n```js\nlet x\n```", "<p><code>code</code></p>\n<pre><code>ind\n</code></pre>\n<pre><code class=\"language-js\">let x\n</code></pre>"],
    ["mail me@example.com", "<p>mail <a href=\"mailto:me@example.com\">me@example.com</a></p>"],
    ["[t](u \"T\")", "<p><a href=\"u\" title=\"T\">t</a></p>"],
    ["[r](<a b>)", "<p><a href=\"a%20b\">r</a></p>"],
    ["![a *b*](x.png \"T\")", "<p><img src=\"x.png\" alt=\"a b\" title=\"T\" /></p>"],
    ["&copy; &amp; \\*", "<p>© &amp; *</p>"],
    ["<https://x.com> and <me@x.com>", "<p><a href=\"https://x.com\">https://x.com</a> and <a href=\"mailto:me@x.com\">me@x.com</a></p>"],
    ["a <kbd>K</kbd>", "<p>a &lt;kbd&gt;K&lt;/kbd&gt;</p>"],
    ["[vs](zed://file/x)", "<p><a href=\"zed://file/x\">vs</a></p>"],
    ["see https://x.com/~user and ~a~", "<p>see <a href=\"https://x.com/~user\">https://x.com/~user</a> and ~a~</p>"],
    ["`~a~` and ~~b~~ and \\~c\\~", "<p><code>~a~</code> and <del>b</del> and ~c~</p>"],
    ["[~a~](http://x/~y \"~t~\")", "<p><a href=\"http://x/~y\" title=\"~t~\">~a~</a></p>"],
    ["1 < 2 and ~3~ \\<x", "<p>1 &lt; 2 and ~3~ &lt;x</p>"],
    ["| <b>a</b> | b |\n| - | - |\n| <i>c</i> | ~d~ |", "<table>\n<thead>\n<tr>\n<th>&lt;b&gt;a&lt;/b&gt;</th>\n<th>b</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>&lt;i&gt;c&lt;/i&gt;</td>\n<td>~d~</td>\n</tr>\n</tbody>\n</table>"],
    ["<a href=\"javascript:x\">y</a>", "<p>&lt;a href=&quot;javascript:x&quot;&gt;y&lt;/a&gt;</p>"],
    ["<http://a_b.com/~x>", "<p><a href=\"http://a_b.com/~x\">http://a_b.com/~x</a></p>"],
  ];

  test("writes what micromark writes for the configured options", () => {
    for (const [markdown, expected] of MICROMARK) expect([markdown, html(markdown)]).toEqual([markdown, `<meta charset="utf-8">${expected}`]);
  });
});

describe("native-code-blocks.test", () => {
  const codeBlock = (overrides: Partial<TextViewBlock & { type: "codeBlock" }> = {}): TextViewBlock =>
    ({ type: "codeBlock", language: "ts", code: "const jitter = backoff();", ...overrides }) as TextViewBlock;

  const doc = (...blocks: TextViewBlock[]): TextViewDocument => ({ blocks });

  function plainText(inlines: readonly TextViewInline[] | undefined): string {
    if (!inlines) return "";
    let out = "";
    for (const inline of inlines) {
      if (inline.type === "text") out += inline.text;
      else if ("content" in inline) out += plainText(inline.content);
    }
    return out;
  }

  describe("prepareCodeBlocks", () => {
    test("a fenced block wraps and keeps its language (known, unknown or none) under the limits", () => {
      for (const language of ["ts", "frobnicate", undefined]) {
        const prepared = prepareCodeBlocks(doc(codeBlock({ language })));
        const block = prepared.blocks[0] as Extract<TextViewBlock, { type: "codeBlock" }>;
        expect(block.wrap).toBe(true);
        expect(block.language).toBe(language);
        expect(block.content).toBe(undefined);
      }
    });

    test("past 50 KiB of UTF-8 or 2,000 lines the block keeps no language (plain)", () => {
      const big = prepareCodeBlocks(doc(codeBlock({ code: "a".repeat(50 * 1024 + 1) })));
      expect((big.blocks[0] as Extract<TextViewBlock, { type: "codeBlock" }>).language).toBe(undefined);
      const many = prepareCodeBlocks(doc(codeBlock({ code: Array(2001).fill("x").join("\n") })));
      expect((many.blocks[0] as Extract<TextViewBlock, { type: "codeBlock" }>).language).toBe(undefined);
      const edge = prepareCodeBlocks(doc(codeBlock({ code: "\u00e9".repeat(25 * 1024) })));
      expect((edge.blocks[0] as Extract<TextViewBlock, { type: "codeBlock" }>).language).toBe("ts");
      const full = prepareCodeBlocks(doc(codeBlock({ code: Array(2000).fill("x").join("\n") })));
      expect((full.blocks[0] as Extract<TextViewBlock, { type: "codeBlock" }>).language).toBe("ts");
    });

    test("a Find mark becomes annotated content spelling the code", () => {
      // "const jitter = backoff();": the mark covers "jitter" at [6, 12).
      const prepared = prepareCodeBlocks(doc(codeBlock({ id: "find-mark:6:12" })));
      const block = prepared.blocks[0] as Extract<TextViewBlock, { type: "codeBlock" }>;
      expect(plainText(block.content)).toBe(block.code);
      const marked = block.content?.find((inline) => inline.type === "highlight");
      expect(marked && plainText([marked])).toBe("jitter");
    });

    test("code blocks nested in lists, quotes and custom nodes are prepared", () => {
      const prepared = prepareCodeBlocks(
        doc(
          { type: "list", items: [{ children: [codeBlock({ language: "py" })] }] },
          { type: "blockquote", children: [codeBlock({ language: "go" })] },
          { type: "custom", name: "quote", children: [codeBlock({ language: "rs" })] },
          { type: "details", summary: [], children: [codeBlock({ language: "rb" })] },
        ),
      );
      const nested = (block: TextViewBlock): Extract<TextViewBlock, { type: "codeBlock" }> => {
        if (block.type === "codeBlock") return block;
        if (block.type === "list") return nested(block.items[0]!.children[0]!);
        if (block.type === "blockquote" || block.type === "details") return nested(block.children[0]!);
        if (block.type === "custom") return nested(block.children![0]!);
        throw new Error("not a container block");
      };
      for (const block of prepared.blocks) expect(nested(block).wrap).toBe(true);
    });

    test("code blocks in footnotes are prepared", () => {
      const document: TextViewDocument = {
        blocks: [],
        footnotes: [{ label: "1", index: 1, children: [codeBlock({ language: "go" })] }],
      };
      const prepared = prepareCodeBlocks(document);
      const block = prepared.footnotes![0]!.children[0] as Extract<TextViewBlock, { type: "codeBlock" }>;
      expect(block.wrap).toBe(true);
      expect(block.language).toBe("go");
    });

    test("a document with no code blocks is returned as it is", () => {
      const document = doc({ type: "paragraph", content: [{ type: "text", text: "hi" }] });
      expect(prepareCodeBlocks(document)).toBe(document);
    });
  });

  describe("hasFencedCodeBlock", () => {
    test("backtick and tilde fences open a block", () => {
      expect(hasFencedCodeBlock("```ts\nx\n```")).toBe(true);
      expect(hasFencedCodeBlock("~~~python\nx\n~~~")).toBe(true);
      expect(hasFencedCodeBlock("text\n   ```go\nx")).toBe(true);
    });

    test("inline fences do not open one here, indented ones do", () => {
      expect(hasFencedCodeBlock("a ``` b inline")).toBe(false);
      expect(hasFencedCodeBlock("    ```ts\ncode")).toBe(true);
      expect(hasFencedCodeBlock("no fences at all")).toBe(false);
    });
  });
});

describe("normalize-html.test", () => {
  const SOURCE_CASES: [string, string][] = [
    ["Press <kbd>Ctrl</kbd>+<kbd>C</kbd><!-- todo -->", "Press Ctrl+C"],
    ["<u>under</u> <mark>marked</mark> x<sup>2</sup> H<sub>2</sub>O <small>small</small> <ins>ins</ins> <del>del</del> <s>s</s>", "under marked x2 H2O small ins del s"],
    ["<span style=\"color: red\">red</span> <font color=\"blue\">blue</font> <abbr title=\"x\">abbr</abbr> <q>q</q> <var>v</var>", "red blue abbr q v"],
    ["<b>bold</b> <strong>strong</strong> <i>it</i> <em>em</em> <B>BOLD</B>", "**bold** **strong** *it* *em* **BOLD**"],
    ["Use <code>npm test</code> and <code>a`b</code> and <code>`x`</code> and <code>&lt;div&gt; &amp; &#x41; &copy; &foo;</code>", "Use `npm test` and ``a`b`` and <code>`x` and `<div> & A © &foo;`"],
    ["<details>\n<summary>Log</summary>\n\nok\n</details>", "\n**Log**\n\n\n\nok\n"],
    ["<details><summary><h3>Title `code`</h3><p>two</p></summary>\n\nBody **bold**\n\n</details>\n\nAfter", "**Title `code` two**\n\n\n\nBody **bold**\n\n\n\n\n\nAfter"],
    ["<table><tr><th>A</th><th>B</th></tr><tr><td>a</td><td>b</td></tr></table>", "A B\n\na b"],
    ["Line one<br>Line two<br/>Line three</br>end", "Line one  \nLine two  \nLine threeend"],
    ["<a href=\"https://example.com/a?b=1&amp;c=2\">link</a> and <a name=\"x\">anchor</a> and <a href=\"x<y>\">odd</a>", "[link](<https://example.com/a?b=1&c=2>) and anchor and [odd](<x%3Cy%3E>)"],
    ["<img src=\"https://example.com/i.png\" alt=\"An [image]\"> <img alt=\"no src\">", "![An \\[image\\]](<https://example.com/i.png>) no src"],
    ["<!-- a comment -->\n\nText <!-- inline --> more", "\n\nText  more"],
    ["<h2>Heading</h2>\n<p>Para <b>one</b></p>\n<p>Para two</p>", "Heading\n\n\nPara **one**\n\n\nPara two"],
    ["<div align=\"center\">\n  <img src=\"logo.png\" width=\"100\">\n  <h1>Project</h1>\n</div>\n\n## Real heading", "\n  ![](<logo.png>)\n  \n\nProject\n\n\n## Real heading"],
    ["`<b>not html</b>` and ```\n<b>fenced</b>\n```", "`<b>not html</b>` and ```\n**fenced**\n```"],
    ["    <b>indented code</b>\n\ntext", "    <b>indented code</b>\n\ntext"],
    ["\\<b>escaped\\</b> <https://example.com> <user@example.com> <3 a < b > c", "\\<b>escaped\\</b> <https://example.com> <user@example.com> <3 a < b > c"],
    ["> quote with <u>u</u>\n> and <b>b</b>", "> quote with u\n> and **b**"],
    ["<US tech> and <公司名>", " and <公司名>"],
    ["<?xml version=\"1.0\"?>\n<root>\n  <item>x</item>\n</root>", "<?xml version=\"1.0\"?>\n\n  x\n"],
    ["text <![CDATA[ x < y ]]> more <?php echo 1; ?> end <!ELEMENT x>", "text <![CDATA[ x < y ]]> more <?php echo 1; ?> end <!ELEMENT x>"],
    ["<pre>\ncode *not* code\n</pre>", "\ncode *not* code\n"],
    ["Paragraph\n<div>interrupt</div>\nmore", "Paragraph\n\n\ninterrupt\n\n\nmore"],
    ["| a | <b>b</b> |\n| - | - |\n| <code>c|d</code> | <br> |", "| a | **b** |\n| - | - |\n| `c|d` |   \n |"],
    ["x <a href=\"/a\"><code>file.ts</code></a> y", "x [`file.ts`](</a>) y"],
  ];

  for (const [input, output] of SOURCE_CASES) {
    test(`as the source: ${JSON.stringify(input).slice(0, 60)}`, () => {
      expect(normalizeMarkdownHtml(input)).toBe(output);
    });
  }

  test("a tag named after an Object.prototype key goes as any other (the engine's text of Object is written out)", () => {
    expect(normalizeMarkdownHtml("<constructor>x</constructor> <b>y</b>")).toBe("x **y**");
  });

  // MD4CParser.cpp `leaveBlock` drops an HTML block (`tryPromoteHtmlBlock` keeps only `<video src>`); raw HTML in text
  // stays text (`MD_FLAG_NOHTMLSPANS`).
  const DROPPED: [string, string][] = [
    ["<?xml version=\"1.0\"?>\n\n  x\n", "\n\n  x\n"],
    ["<!DOCTYPE html>\ntext", "\ntext"],
    ["<![CDATA[\nraw\n]]>\n\nafter", "\n\n\n\nafter"],
    ["> a\n> <?x\n> y?>\n> b", "> a\n> \n>\n> b"],
    ["- item\n  <?pi?>\n- next", "- item\n  \n- next"],
  ];

  for (const [input, output] of DROPPED) {
    test(`MD4C drops the HTML block: ${JSON.stringify(input)}`, () => {
      expect(dropHtmlBlocks(input)).toBe(output);
    });
  }

  test("HTML in text, code and indented code stays", () => {
    for (const text of ["a <?php x ?> b", "    <?x?>\n", "```\n<?x?>\n```", "<3 and a < b"]) expect(dropHtmlBlocks(text)).toBe(text);
  });
});

describe("prose-links.test", () => {
  const SES = "ses_0123456789abcdef0123456789";
  const matches = (pattern: string | RegExp, text: string) =>
    [...text.matchAll(new RegExp(pattern instanceof RegExp ? pattern.source : pattern, "g"))].map((m) => m[0]);

  test("prose file patterns: paths and URLs match whole, ordinary prose does not", () => {
    const cases: [string, string[]][] = [
      ["open src/a.ts:12 now", ["src/a.ts:12"]],
      ["see backoff.ts here", ["backoff.ts"]],
      ["the file is at /Users/demo/x.md.", ["/Users/demo/x.md"]],
      ["weird a/b/c/d here", ["a/b/c/d"]],
      ["see http://localhost:3000/x now", ["http://localhost:3000/x"]],
      ["see https://[::1]/x now", ["https://[::1]/x"]],
      ["see (https://example.com/a(b)) end", ["https://example.com/a(b)"]],
      ["run npm test", []],
      ["a/b testing", []],
      ["docs at example.com/docs", []],
    ];
    for (const [text, expected] of cases) expect(matches(PROSE_FILE_PATTERN, text)).toEqual(expected);
  });

  test("the gate only opens parsing for texts that may hold a prose link", () => {
    expect(mayHaveProseLinks("run npm test")).toBe(false);
    expect(mayHaveProseLinks("see backoff.ts")).toBe(true);
    expect(mayHaveProseLinks(`ask ${SES}`)).toBe(true);
  });

  test("a session mention is a whole known id, @session: included, glued text excluded", () => {
    const pattern = sessionMentionPattern(new Set([SES]));
    expect(pattern).not.toBeNull();
    expect(matches(pattern!, `ask ${SES} or @session:${SES} done`)).toEqual([SES, `@session:${SES}`]);
    expect(matches(pattern!, `x${SES} and ${SES}extra`)).toEqual([]);
    expect(sessionMentionPattern(new Set(["not-a-session"]))).toBeNull();
  });

  test("the combined pattern covers paths and sessions together", () => {
    const pattern = proseTextPattern(new Set([SES]), null);
    expect(matches(pattern, `open src/a.ts:12, ask ${SES}.`)).toEqual(["src/a.ts:12", SES]);
  });
});

describe("tilde.test", () => {
  describe("doubleSingleTildeStrikethrough", () => {
    const cases: [string, string][] = [
      // A flanking pair becomes the double-tilde pair NSH 0.9 strikes.
      ["~a~", "~~a~~"],
      ["a ~b~ c", "a ~~b~~ c"],
      ["~a~ and ~b~", "~~a~~ and ~~b~~"],
      // MD4C strikes "~a~b~c~" whole with the inner tildes visible; the outer pair doubles and the
      // unmatched inner singles are escaped, so TextView shows exactly that.
      ["~a~b~c~", "~~a\\~b\\~c~~"],
      // Intraword: MD4C's opener needs whitespace/punctuation/a line edge before it, so these never pair.
      ["a~b~c", "a~b~c"],
      ["x~a~y", "x~a~y"],
      ["word ~a~word done~", "word ~~a\\~word done~~"],
      ["x ~a~.", "x ~~a~~."],
      ["(~a~)", "(~~a~~)"],
      ["~!a~", "~~!a~~"],
      ["~a!~ more", "~~a!~~ more"],
      // Nesting and existing doubles: TextView nests `~~` by the same flanking, so every run doubles.
      ["~a ~b~ c~", "~~a ~~b~~ c~~"],
      ["~~a ~b~ c~~", "~~a ~~b~~ c~~"],
      ["~a ~~b~~ c~", "~~a ~~b~~ c~~"],
      // Whitespace-edged and punctuation-against-a-word tildes: MD4C may pair the first two, but TextView
      // will not strike a doubled pair whose opener is followed by whitespace or whose closer is preceded
      // by it, so they stay as written.
      ["a ~ b ~ c", "a ~ b ~ c"],
      ["~ a~", "~ a~"],
      ["~a ~", "~a ~"],
      ["a~!a~", "a~!a~"],
      ["~a!~more", "~a!~more"],
      ["~a", "~a"],
      ["a~", "a~"],
      ["~", "~"],
      // Already double, triple, or escaped: as written.
      ["~~x~~", "~~x~~"],
      ["~~x~~ and ~y~", "~~x~~ and ~~y~~"],
      ["a ~~~x~~~ b", "a ~~~x~~~ b"],
      ["\\~x\\~", "\\~x\\~"],
      ["\\\\~x~", "\\\\~~x~~"],
      // Literal contexts are never touched.
      ["`code ~x~`", "`code ~x~`"],
      ["`code ~x~` and ~y~", "`code ~x~` and ~~y~~"],
      ["```\ncode ~x~\n```\n\n~y~", "```\ncode ~x~\n```\n\n~~y~~"],
      ["~~~\n~x~\n~~~\n\n~y~", "~~~\n~x~\n~~~\n\n~~y~~"],
      ["    indented ~x~\n\n~y~", "    indented ~x~\n\n~~y~~"],
      ["[l](http://x/~a~)", "[l](http://x/~a~)"],
      ["[l](<http://x/~a~>)", "[l](<http://x/~a~>)"],
      ["[l](http://x/~a~ \"~t~\")", "[l](http://x/~a~ \"~t~\")"],
      ["[~a~](http://x/~y~)", "[~~a~~](http://x/~y~)"],
      ["<http://x/~u~>", "<http://x/~u~>"],
      // Bare URLs stay whole although MD4C's permissive autolinks truncate a URL at its first tilde and
      // strike inside it (link "https://x.com/", struck "user"): TextView autolinks the whole URL either
      // way, an existing difference.
      ["see https://x.com/~user~/ end", "see https://x.com/~user~/ end"],
      ["see https://x.com/~a~ and ~b~", "see https://x.com/~a~ and ~~b~~"],
      // Inline blocks pair separately: never across list items, a heading, table cells or a link boundary.
      ["- ~a\n- b~", "- ~a\n- b~"],
      ["# ~a\nb~", "# ~a\nb~"],
      ["~a\n# b~", "~a\n# b~"],
      ["Title ~a\n===\n\npara b~", "Title ~a\n===\n\npara b~"],
      ["| ~a |\n| --- |\n| b~ |", "| ~a |\n| --- |\n| b~ |"],
      ["| ~a | b~ |\n| --- | --- |", "| ~a | b~ |\n| --- | --- |"],
      ["[~a](http://x) b~", "[~a](http://x) b~"],
      ["~a [b~](http://x)", "~a [b~](http://x)"],
      // Pairs spanning a whole link or image from outside pair (MD4C strikes across them); alt text is left.
      ["~a [b](http://x) c~", "~~a [b](http://x) c~~"],
      ["~a ![b](i.png) c~", "~~a ![b](i.png) c~~"],
      ["![~a~](i.png)", "![~a~](i.png)"],
      ["![a ~b~ c](i.png)", "![a ~b~ c](i.png)"],
      // Footnote-shaped labels stay as written; the prose around them still pairs.
      ["Footnote[^a~b~] text ~c~", "Footnote[^a~b~] text ~~c~~"],
      // Reference-link labels are displayed text and pair; their definitions do not.
      ["[~a~][r]\n\n[r]: http://x/~y~", "[~~a~~][r]\n\n[r]: http://x/~y~"],
      // Mixed lengths, MD4C's stacks: a single pair crossed by a double pair (or holding an unmatched
      // double) stays as written; a single pair beside an unmatched double still doubles.
      ["~a ~~b~ c~~", "~a ~~b~ c~~"],
      ["~~a ~b~~ c~", "~~a ~b~~ c~"],
      ["~~a ~b~ c~", "~~a ~~b~~ c~"],
      ["~a~ ~~", "~~a~~ ~~"],
      ["~~ ~a~", "~~ ~~a~~"],
      ["~a~b~~c~~", "~a~b~~c~~"],
      ["~~a~~b~c~", "~~a~~b~c~"],
      // Same block across a soft break, a blockquote line, or a pipe that is no table still pairs.
      ["~a\nb~", "~~a\nb~~"],
      ["> ~a\n> b~", "> ~~a\n> b~~"],
      ["~a | b~", "~~a | b~~"],
      // MD4C whitespace is exact (not JS \s): U+2028, U+2029 and U+FEFF are not whitespace before
      // an opener, so no pair forms; U+00A0 is, so it doubles. TextView whitespace differs again
      // (Unicode White_Space): U+FEFF inside the pair does not block the doubled closer.
      ["x\u2028~a~ y", "x\u2028~a~ y"],
      ["x\u2029~a~ y", "x\u2029~a~ y"],
      ["x\ufeff~a~ y", "x\ufeff~a~ y"],
      ["x\u00a0~a~ y", "x\u00a0~~a~~ y"],
      ["~a\ufeff~ end", "~~a\ufeff~~ end"],
      // Neighbours are codepoints: astral punctuation neighbours pair (MD4C decodes them), an
      // astral digit and a zero-width space do not, and a combining mark is not punctuation.
      ["\u{1F600}~a~ end", "\u{1F600}~~a~~ end"],
      ["~a~\u{1F600} end", "~~a~~\u{1F600} end"],
      ["~\u{1F600}~ end", "~~\u{1F600}~~ end"],
      ["~a~\u{1D7CF} end", "~a~\u{1D7CF} end"],
      ["~a~\u{1F1FA}\u{1F1F8} end", "~~a~~\u{1F1FA}\u{1F1F8} end"],
      ["\u{1F468}\u200d\u{1F469}\u200d\u{1F467}~a~ end", "\u{1F468}\u200d\u{1F469}\u200d\u{1F467}~~a~~ end"],
      ["~#\ufe0f\u20e3~ end", "~~#\ufe0f\u20e3~~ end"],
      ["x\u200b~a~ y", "x\u200b~a~ y"],
      ["e\u0301~a~", "e\u0301~a~"],
      ["~e\u0301~ end", "~~e\u0301~~ end"],
      ["©~a~ ©", "©~~a~~ ©"],
      ["x ~\na~", "x ~\na~"],
      // Mixed lines: only the flanking singles double.
      [
        "~one~ and `code ~two~`\n~~three~~ https://x.com/~user~/ \\~four\\~\na ~ b ~ c and [l](http://x/~a~)",
        "~~one~~ and `code ~two~`\n~~three~~ https://x.com/~user~/ \\~four\\~\na ~ b ~ c and [l](http://x/~a~)",
      ],
    ];
    for (const [input, expected] of cases) {
      test(`${JSON.stringify(input)} -> ${JSON.stringify(expected)}`, () => {
        expect(doubleSingleTildeStrikethrough(input)).toBe(expected);
      });
    }
  });
});

describe("tilde-oracle.test", () => {
  type Inline = any;
  type Block = any;
  interface Chars { visible: string; struck: [number, number][] }

  function push(out: { t: string; s: number }[], text: string, struck: boolean) {
    for (const ch of text) out.push({ t: ch, s: struck ? 1 : 0 });
  }
  function inlineText(list: Inline[], struck: boolean, out: { t: string; s: number }[]) {
    for (const part of list ?? []) {
      if (part.type === "text" || part.type === "keyboard") push(out, part.text, struck);
      else if (part.type === "code") push(out, part.code, struck);
      else if (part.type === "break") push(out, "\n", struck);
      else if (part.type === "strikethrough") inlineText(part.content, true, out);
      else if (part.type === "image") push(out, part.alt ?? "", struck);
      else if (part.type === "footnoteReference") push(out, `[^${part.label}]`, struck);
      else if (part.type === "custom") push(out, part.text ?? "", struck);
      else if (Array.isArray(part.content)) inlineText(part.content, struck, out);
    }
  }
  function blockText(block: Block, out: { t: string; s: number }[]) {
    if (!block) return;
    if (block.type === "paragraph" || block.type === "heading") inlineText(block.content, false, out);
    else if (block.type === "codeBlock") push(out, block.code ?? "", false);
    else if (block.type === "list")
      for (const item of block.items ?? []) for (const child of item.children ?? []) { blockText(child, out); push(out, "\n", false); }
    else if (block.type === "table") {
      const cells = [...(block.head ?? []), ...((block.rows ?? []).flat())];
      for (const cell of cells) { inlineText(cell.content, false, out); push(out, " ", false); }
    } else if (Array.isArray(block.children)) for (const child of block.children) { blockText(child, out); push(out, "\n", false); }
    else if (typeof block.text === "string") push(out, block.text, false);
  }
  function rendered(doc: any): Chars {
    const out: { t: string; s: number }[] = [];
    for (const block of doc.blocks ?? []) { blockText(block, out); push(out, "\n\n", false); }
    return normalize(out);
  }
  /** One side's visible text with struck ranges: whitespace runs collapse to one space (struck if any
   * char in the run is), edges trimmed — the same for MD4C's result and NSH's. */
  function normalize(chars: { t: string; s: number }[]): Chars {
    const collapsed: { t: string; s: number }[] = [];
    for (const ch of chars) {
      if (/\s/.test(ch.t)) {
        const last = collapsed[collapsed.length - 1];
        if (last && last.t === " ") { if (ch.s) last.s = 1; continue; }
        collapsed.push({ t: " ", s: ch.s });
      } else collapsed.push({ ...ch });
    }
    while (collapsed.length && collapsed[0]!.t === " ") collapsed.shift();
    while (collapsed.length && collapsed[collapsed.length - 1]!.t === " ") collapsed.pop();
    const struck: [number, number][] = [];
    let open = -1;
    collapsed.forEach((ch, index) => {
      if (ch.s && open < 0) open = index;
      if (!ch.s && open >= 0) { struck.push([open, index]); open = -1; }
    });
    if (open >= 0) struck.push([open, collapsed.length]);
    return { visible: collapsed.map((ch) => ch.t).join(""), struck };
  }
  function fromOracle(result: { visible: string; struck: [number, number][] }): Chars {
    const struckSet = new Set<number>();
    for (const [start, end] of result.struck) for (let i = start; i < end; i += 1) struckSet.add(i);
    return normalize([...result.visible].map((t, i) => ({ t, s: struckSet.has(i) ? 1 : 0 })));
  }

  describe("single-tilde oracle (MD4C)", () => {
    for (const entry of TILDE_ORACLE_CASES) {
      test(JSON.stringify(entry.input), () => {
        const expected = fromOracle(entry.nsh ?? entry.md4c);
        const actual = rendered(parseMarkdownDocument(entry.input));
        expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
      });
    }
  });
});

describe("standalone image parse reuse", () => {
  test("a settled text with images derives them from its single parse", () => {
    const text = "Here is the chart:\n\n![Retries](test/fixtures/logo.png)\n\nInline ![logo](test/fixtures/logo.png) text.";
    const before = markdownWork.parses;
    const parsed = parseSettledMarkdown(text);
    expect(markdownWork.parses - before).toBe(1);
    expect([...parsed.standaloneImages]).toEqual(["test/fixtures/logo.png"]);
  });

  test("an image alone in a quote, a list item, a table cell (head or body) or a link is standalone; one in a line of text is not", () => {
    const found = (text: string) => [...parseSettledMarkdown(text).standaloneImages].sort();
    expect(found("> ![quoted](quote.png)")).toEqual(["quote.png"]);
    expect(found("- ![item](item.png)\n- text ![inline](inline.png) here")).toEqual(["item.png"]);
    expect(found("| ![head](head.png) | b |\n| - | - |\n| ![cell](cell.png) | words ![inline](inline.png) |")).toEqual(["cell.png", "head.png"]);
    expect(found("[![badge](badge.png)](https://example.com/build)")).toEqual(["badge.png"]);
  });

  test("a linked document hands over its standalone images without parsing again", () => {
    const before = markdownWork.parses;
    const linked = { standaloneImages: new Set(["chart.png"]) };
    expect(standaloneImagesOf("![chart](chart.png)", linked)).toBe(linked.standaloneImages);
    expect(markdownWork.parses).toBe(before);
    expect([...standaloneImagesOf("![chart](chart.png)", null)]).toEqual(["chart.png"]);
    expect(markdownWork.parses).toBe(before + 1);
  });
});

describe("settled document reuse", () => {
  test("a settled text parsed again reuses its document instead of parsing twice", () => {
    const text = "Reused paragraph with `code` and a quote:\n\n> quoted line\n\n```ts\nconst x = 1;\n```\n";
    const before = markdownWork.parses;
    const first = parseSettledMarkdown(text);
    expect(markdownWork.parses - before).toBe(1);
    const again = parseSettledMarkdown(text);
    expect(again).toBe(first);
    expect(markdownWork.parses - before).toBe(1);
  });

  test("the settled document cache evicts past 64 entries and 512k characters", () => {
    // 65 distinct texts: the first falls out of a 64-entry cache.
    const first = "bounded entry 0";
    parseSettledMarkdown(first);
    for (let i = 1; i <= 64; i++) parseSettledMarkdown(`bounded entry ${i}`);
    let before = markdownWork.parses;
    parseSettledMarkdown(first);
    expect(markdownWork.parses - before).toBe(1);
    // Six 120k-character texts cannot all stay in 512k characters: the first is evicted.
    const big = `big entry 0 ${"x".repeat(120_000)}`;
    parseSettledMarkdown(big);
    for (let i = 1; i <= 5; i++) parseSettledMarkdown(`big entry ${i} ${"y".repeat(120_000)}`);
    before = markdownWork.parses;
    parseSettledMarkdown(big);
    expect(markdownWork.parses - before).toBe(1);
  });
});

describe("link-confirm.test", () => {
  // Native asks before a web link opens unless every link to it shows its own address.
  const confirm = (source: string, url: string) => shouldConfirmExternalLink(parseMarkdownDocument(source), url);

  test("a label that hides the address asks, a link that shows its own address does not", () => {
    expect(confirm("[Click here](https://evil.example/a)", "https://evil.example/a")).toBe(true);
    expect(confirm("[https://good.example](https://evil.example)", "https://evil.example")).toBe(true);
    expect(confirm("see https://good.example/x for details", "https://good.example/x")).toBe(false);
    expect(confirm("[https://good.example/x](https://good.example/x)", "https://good.example/x")).toBe(false);
  });

  test("one link that hides the address is enough to ask, and an address the document does not link asks", () => {
    expect(confirm("https://good.example/x and [docs](https://good.example/x)", "https://good.example/x")).toBe(true);
    expect(confirm("[**bold** label](https://a.example)", "https://a.example")).toBe(true);
    expect(confirm("no links here", "https://a.example")).toBe(true);
  });
});

describe("file-link-classify.test", () => {
  const root = "/repo";
  const explicit = { folderRoot: root, decodeHref: true, explicitLink: true };
  const target = (value: string, options: Parameters<typeof classifyAssistantFileLink>[1] = explicit) => {
    const found = classifyAssistantFileLink(value, options);
    return found?.kind === "directFile" || found?.kind === "ambiguousFileCandidate" ? { kind: found.kind, path: found.target.path, from: found.target.lineStart, to: found.target.lineEnd } : (found?.kind ?? null);
  };

  test("a file: URL, a Windows path and a plain path name the file and the lines a link asks for", () => {
    expect(target("file:///repo/src/a.ts#L10-L20")).toEqual({ kind: "directFile", path: "/repo/src/a.ts", from: 10, to: 20 });
    expect(target("file:///C:/Users/x/a.ts#L7")).toEqual({ kind: "directFile", path: "C:/Users/x/a.ts", from: 7, to: undefined });
    expect(target("file:///repo/my%20file.ts")).toMatchObject({ path: "/repo/my file.ts" });
    expect(target("C:\\proj\\src\\a.ts#L3", { explicitLink: true })).toMatchObject({ path: "C:/proj/src/a.ts", from: 3 });
    expect(target("src/a.ts:12:3", { folderRoot: root, explicitLink: true })).toEqual({ kind: "directFile", path: "/repo/src/a.ts", from: 12, to: undefined });
    expect(target("/repo/src/a.ts#L5")).toMatchObject({ path: "/repo/src/a.ts", from: 5 });
  });

  test("a link into the folder resolves under its root; one that climbs out of it, or asks for impossible lines, opens nothing", () => {
    expect(target("./src/../lib/b.ts")).toMatchObject({ path: "/repo/lib/b.ts" });
    expect(target("../outside.ts")).toBeNull();
    expect(target("../../etc/passwd")).toBeNull();
    expect(target("file:///repo/a.ts#L0")).toBeNull();
    expect(target("file:///repo/a.ts#L9-L3")).toBeNull();
  });

  test("a bare file name in text is only a candidate, in a written link it is the file; addresses and other schemes are external", () => {
    expect(target("a.ts", { folderRoot: root })).toEqual({ kind: "ambiguousFileCandidate", path: "/repo/a.ts", from: undefined, to: undefined });
    expect(target("a.ts")).toMatchObject({ kind: "directFile", path: "/repo/a.ts" });
    expect(target("https://example.com/a.ts", { folderRoot: root })).toBe("external");
    expect(target("mailto:a@b.c", { folderRoot: root })).toBe("external");
    expect(target("example.com/a.ts", { folderRoot: root })).toBeNull();
    expect(target("two words.ts", { folderRoot: root })).toBeNull();
  });
});

describe("link-target.test", () => {
  test("a script, data or unknown scheme is blocked whatever its case or hidden characters; web, mail, file, drive and line targets are not", () => {
    for (const url of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " java\tscript:x", "data:text/html,x", "vbscript:x", "abc:def"]) expect([url, isBlockedLinkTarget(url)]).toEqual([url, true]);
    for (const url of ["https://a.example", "HTTP://A", "mailto:a@b.c", "file:///tmp/a.ts", "C:\\a\\b.ts", "a.ts:12", "a.ts:12:3-14:2", "#top", "./src/a.ts", "src/a.ts"]) expect([url, isBlockedLinkTarget(url)]).toEqual([url, false]);
  });

  test("a pressed link opens a web page, a file of the folder (file:// dropped), a heading, or nothing", () => {
    expect(classifyLinkTarget("https://a.example/x")).toEqual({ kind: "web", url: "https://a.example/x" });
    expect(classifyLinkTarget("mailto:a@b.c")).toEqual({ kind: "web", url: "mailto:a@b.c" });
    expect(classifyLinkTarget("file:///tmp/a.ts")).toEqual({ kind: "file", path: "/tmp/a.ts" });
    expect(classifyLinkTarget("src/a.ts")).toEqual({ kind: "file", path: "src/a.ts" });
    expect(classifyLinkTarget("#top")).toEqual({ kind: "anchor" });
    expect(classifyLinkTarget("javascript:alert(1)")).toEqual({ kind: "blocked" });
  });
});

describe("reply-gallery.test", () => {
  type Shape = string | { gallery: string[] } | { quote: Shape[] } | { alert: Shape[] } | { list: Shape[][] };
  const shape = (block: TextViewBlock): Shape => {
    if (block.type === "custom" && block.name === "reply-image-gallery") {
      return { gallery: (block.data as { image: { src: string }; link?: { url: string } | null }[]).map((item) => item.image.src + (item.link ? " -> " + item.link.url : "")) };
    }
    if (block.type === "custom" && block.name === "quote") return { quote: (block.children ?? []).map(shape) };
    if (block.type === "blockquote") return { alert: block.children.map(shape) };
    if (block.type === "list") return { list: block.items.map((item) => item.children.map(shape)) };
    return block.type === "paragraph" ? "p:" + block.content.map((part) => (part.type === "text" ? part.text : part.type)).join("") : block.type;
  };
  const galleries = (text: string) => withReplyImageGalleries(parseMarkdownDocument(text)).blocks.map(shape);

  test("paragraphs of standalone images become one thumbnail row; a paragraph of text ends it", () => {
    expect(galleries("![a](x.png)\n\n![b](y.png)\n\ntext\n\n![c](z.png)")).toEqual([{ gallery: ["x.png", "y.png"] }, "p:text", { gallery: ["z.png"] }]);
    expect(galleries("![a](x.png) ![b](y.png)")).toEqual([{ gallery: ["x.png", "y.png"] }]);
  });

  test("an image in a link keeps its link in the row, and an image inside a line of text stays in the text", () => {
    expect(galleries("[![a](x.png)](https://l.example)\n\n![b](y.png)")).toEqual([{ gallery: ["x.png -> https://l.example", "y.png"] }]);
    expect(galleries("text ![inline](x.png) more")).toEqual(["p:text image more"]);
  });

  test("a quote, an alert and a list item group their own images", () => {
    expect(galleries("> ![a](x.png)\n>\n> ![b](y.png)")).toEqual([{ quote: [{ gallery: ["x.png", "y.png"] }] }]);
    expect(galleries("> [!NOTE]\n> ![a](x.png)\n>\n> ![b](y.png)")).toEqual([{ alert: [{ gallery: ["x.png", "y.png"] }] }]);
    expect(galleries("- ![c](z.png)\n\n  ![d](w.png)")).toEqual([{ list: [[{ gallery: ["z.png", "w.png"] }]] }]);
  });
});
