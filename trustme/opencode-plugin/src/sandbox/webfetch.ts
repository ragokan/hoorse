// webfetch for agents (docs/trustme.md#agent-computers). OpenCode 2.7.0 has no such tool: it fetches from Code Mode, which
// the sandbox refuses, and which resolves a name again when it connects, so a name that changes its answer in between
// could reach the home network. This one resolves each address once, checks it, and connects to exactly that address, for
// every redirect too. Its name, input and result are those of OpenCode 2.6's tool: the page as Markdown, text or HTML.
import type { Plugin } from "@opencode/plugin";
import type { Info } from "@opencode/plugin/promise/tool";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { type Net, publicAddress } from "./network";

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 10;
const DEFAULT_TIMEOUT_SECONDS = 30;
const MAX_TIMEOUT_SECONDS = 120;
const USER_AGENT =
  "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OpenCode-User/1.0; +https://opencode.ai";

type Format = "markdown" | "text" | "html";

const ACCEPT: Record<Format, string> = {
  markdown:
    "text/markdown;q=1.0, text/x-markdown;q=0.9, text/plain;q=0.8, text/html;q=0.7, */*;q=0.1",
  text: "text/plain;q=1.0, text/markdown;q=0.9, text/html;q=0.8, */*;q=0.1",
  html: "text/html;q=1.0, application/xhtml+xml;q=0.9, text/plain;q=0.8, text/markdown;q=0.7, */*;q=0.1",
};

export class FetchRefused extends Error {}

function checkUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new FetchRefused("That isn't a web address.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new FetchRefused("URL must use http:// or https://");
  if (url.username || url.password) throw new FetchRefused("URL must not include credentials");
  url.hash = "";
  return url;
}

interface Response {
  status: number;
  headers: IncomingMessage["headers"];
  body: Buffer;
}

/** One GET to `url`, connected to `pin` only, never through a shared connection. */
function getOnce(
  url: URL,
  pin: { address: string; family: 4 | 6 },
  format: Format,
  signal: AbortSignal,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = url.protocol === "https:" ? httpsRequest : httpRequest;
    const host = url.hostname.replace(/^\[|\]$/g, "");
    // The one address that was checked, whatever the name answers now.
    const pinned: LookupFunction = (_name, options, callback) => {
      if (options.all) (callback as (error: null, addresses: (typeof pin)[]) => void)(null, [pin]);
      else callback(null, pin.address, pin.family);
    };
    const options: RequestOptions = {
      host,
      ...(url.port ? { port: url.port } : {}),
      path: url.pathname + url.search,
      method: "GET",
      agent: false,
      ...(isIP(host) ? {} : { servername: host }),
      lookup: pinned,
      headers: {
        "User-Agent": USER_AGENT,
        Accept: ACCEPT[format],
        "Accept-Language": "en-US,en;q=0.9",
        "Accept-Encoding": "gzip, deflate, br",
      },
      signal,
    };
    const req = request(options, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          req.destroy(new Error(`Response too large (exceeds ${MAX_BYTES} byte limit)`));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks),
        }),
      );
      response.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

function decoded(response: Response): Buffer {
  const encoding = (response.headers["content-encoding"] ?? "").trim().toLowerCase();
  const limit = { maxOutputLength: MAX_BYTES };
  if (encoding === "gzip" || encoding === "x-gzip") return gunzipSync(response.body, limit);
  if (encoding === "deflate") return inflateSync(response.body, limit);
  if (encoding === "br") return brotliDecompressSync(response.body, limit);
  return response.body;
}

export interface PinnedFetch {
  url: string;
  contentType: string;
  text: string;
}

/**
 * Fetches `start`, following redirects; each address is pinned (pinAddress) and each new URL goes through `check`
 * (the agent's permission rules) first.
 */
export async function pinnedFetch(
  start: string,
  options: Net & {
    format: Format;
    timeoutMs: number;
    check?: (url: string) => Promise<void>;
    signal?: AbortSignal;
  },
): Promise<PinnedFetch> {
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let url = checkUrl(start);
  for (let redirects = 0; ; redirects++) {
    const pin = await publicAddress(url.hostname.replace(/^\[|\]$/g, ""), options);
    if ("refused" in pin) throw new FetchRefused(pin.refused);
    let response: Response;
    try {
      response = await getOnce(url, pin, options.format, signal);
    } catch (error) {
      if (timeout.aborted) throw new Error("Request timed out", { cause: error });
      throw error;
    }
    const location = response.headers.location;
    if ([301, 302, 303, 307, 308].includes(response.status) && typeof location === "string") {
      if (redirects >= MAX_REDIRECTS)
        throw new Error(`Too many redirects (more than ${MAX_REDIRECTS})`);
      url = checkUrl(new URL(location, url).href);
      await options.check?.(url.href);
      continue;
    }
    if (response.status < 200 || response.status >= 300)
      throw new Error(`The page answered ${response.status}.`);
    const contentType = response.headers["content-type"] ?? "";
    const mime = contentType.split(";")[0].trim().toLowerCase();
    if (mime.startsWith("image/"))
      throw new Error(`Unsupported fetched image content type: ${mime}`);
    if (mime && !isTextual(mime)) throw new Error(`Unsupported fetched file content type: ${mime}`);
    return { url: url.href, contentType, text: new TextDecoder().decode(decoded(response)) };
  }
}

const isTextual = (mime: string) =>
  mime.startsWith("text/") ||
  /^application\/(json|xml|xhtml\+xml|javascript|ecmascript|ld\+json|rss\+xml|atom\+xml|x-yaml|yaml|toml)$/.test(
    mime,
  ) ||
  mime.endsWith("+json") ||
  mime.endsWith("+xml");

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  laquo: "«",
  raquo: "»",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
  reg: "®",
  trade: "™",
  euro: "€",
  middot: "·",
  bull: "•",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code =
        name[1] === "x" || name[1] === "X"
          ? parseInt(name.slice(2), 16)
          : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const SKIPPED = new Set([
  "script",
  "style",
  "noscript",
  "iframe",
  "object",
  "embed",
  "svg",
  "template",
  "head",
  "canvas",
]);
const BLOCKS = new Set([
  "p",
  "div",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "aside",
  "nav",
  "figure",
  "figcaption",
  "form",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "ul",
  "ol",
  "dl",
  "dt",
  "dd",
  "address",
  "details",
  "summary",
  "fieldset",
]);

interface HtmlElement {
  tagName: string;
  getAttribute(name: string): string | null;
  onEndTag(handler: () => void): void;
}

/** What a tag's handler writes with: the output, Markdown-only marks, and the work to do at its end tag. */
interface Writer {
  push(text: string): void;
  mark(text: string): void;
  ending(element: HtmlElement, handler: () => void): void;
  absolute(href: string): string;
  plain: boolean;
  preformatted: number;
}

/** Wraps an element's text in a Markdown mark. */
const wrap =
  (open: string, close = open) =>
  (element: HtmlElement, w: Writer) => {
    w.mark(open);
    w.ending(element, () => w.mark(close));
  };

/** A block: a blank line before and after, with `prefix` (a Markdown mark) at its start. */
const block =
  (prefix = "") =>
  (element: HtmlElement, w: Writer) => {
    w.push("\n\n");
    if (prefix) w.mark(prefix);
    w.ending(element, () => w.push("\n\n"));
  };

const TAGS: Record<string, (element: HtmlElement, w: Writer) => void> = {
  ...Object.fromEntries([...BLOCKS].map((tag) => [tag, block()])),
  ...Object.fromEntries(
    [1, 2, 3, 4, 5, 6].map((level) => [`h${level}`, block(`${"#".repeat(level)} `)]),
  ),
  blockquote: block("> "),
  br: (_element, w) => w.push("\n"),
  hr: (_element, w) => w.push(w.plain ? "\n\n" : "\n\n---\n\n"),
  li: (_element, w) => w.push(w.plain ? "\n" : "\n- "),
  tr: (element, w) => w.ending(element, () => w.push("\n")),
  td: (element, w) => w.ending(element, () => w.push(" | ")),
  th: (element, w) => w.ending(element, () => w.push(" | ")),
  strong: wrap("**"),
  b: wrap("**"),
  em: wrap("_"),
  i: wrap("_"),
  code: (element, w) => {
    if (w.preformatted === 0) wrap("`")(element, w);
  },
  pre: (element, w) => {
    w.push("\n\n");
    w.mark("```\n");
    w.preformatted++;
    w.ending(element, () => {
      w.preformatted--;
      w.mark("\n```");
      w.push("\n\n");
    });
  },
  a: (element, w) => {
    const href = element.getAttribute("href");
    if (!href || /^\s*javascript:/i.test(href)) return;
    w.mark("[");
    w.ending(element, () => w.mark(`](${w.absolute(href)})`));
  },
  img: (element, w) => {
    const src = element.getAttribute("src");
    const alt = element.getAttribute("alt") ?? "";
    if (src && !w.plain) w.push(`![${alt}](${w.absolute(src)})`);
    else if (alt) w.push(alt);
  },
};

/** Readable Markdown (or plain text) from an HTML page, with Bun's built-in HTMLRewriter. */
export async function htmlToMarkdown(html: string, base: string, plain = false): Promise<string> {
  const out: string[] = [];
  let skipped = 0;
  const w: Writer = {
    push: (text) => out.push(text),
    mark: (text) => {
      if (!plain) out.push(text);
    },
    ending: (element, handler) => {
      try {
        element.onEndTag(handler);
      } catch {
        // A void element has no end tag.
      }
    },
    absolute: (href) => {
      try {
        return new URL(href, base).href;
      } catch {
        // Not a URL: kept as written.
        return href;
      }
    },
    plain,
    preformatted: 0,
  };
  const Rewriter: new () => HTMLRewriterLike = HTMLRewriter;
  const rewriter = new Rewriter()
    .on("*", {
      element(element: HtmlElement) {
        const tag = element.tagName.toLowerCase();
        if (SKIPPED.has(tag)) {
          skipped++;
          w.ending(element, () => skipped--);
        } else if (skipped === 0) TAGS[tag]?.(element, w);
      },
    })
    .onDocument({
      text(chunk: { text: string }) {
        if (skipped > 0) return;
        const text = decodeEntities(chunk.text);
        out.push(w.preformatted > 0 ? text : text.replace(/\s+/g, " "));
      },
    });
  await rewriter.transform(new globalThis.Response(html)).text();
  return out
    .join("")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, "").replace(/^ +(?=\S)/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

interface HTMLRewriterLike {
  on(selector: string, handlers: { element(element: HtmlElement): void }): HTMLRewriterLike;
  onDocument(handlers: { text(chunk: { text: string }): void }): HTMLRewriterLike;
  transform(response: globalThis.Response): globalThis.Response;
}

/** The page in the format asked for: HTML becomes Markdown or text; anything else stays as it came. */
export async function convertPage(page: PinnedFetch, format: Format): Promise<string> {
  const html = /text\/html|application\/xhtml\+xml/i.test(page.contentType);
  if (!html || format === "html") return page.text;
  return htmlToMarkdown(page.text, page.url, format === "text");
}

/** OpenCode's permission resources for a site: the origin and everything under it (Permission.site in OpenCode). */
function site(url: string): string[] {
  const origin = /^https?:\/\/[^/\\?#@\s*]+(?=[/\\?#]|$)/i.exec(url)?.[0];
  return origin ? [origin, `${origin}/*`] : [];
}

/** The webfetch tool. It asks OpenCode's `webfetch` permission, for a redirect's address again, and pins every address. */
export function webfetchTool(ctx: Pick<Plugin.Context, "permission">, net: Net = {}): Info {
  return {
    name: "webfetch",
    description:
      "Fetch content from an HTTP or HTTPS URL and return it as text, markdown, or HTML. Markdown is the default.\n\nUse a more targeted tool when one is available. This tool is read-only. Large text results may be replaced with a preview while the complete output is retained in managed storage.",
    options: { codemode: false },
    input: {
      type: "object",
      additionalProperties: false,
      required: ["url"],
      properties: {
        url: { type: "string", description: "The HTTP or HTTPS URL to fetch content from" },
        format: {
          enum: ["text", "markdown", "html"],
          description: "The format to return the content in. Defaults to markdown.",
        },
        timeout: {
          type: "number",
          exclusiveMinimum: 0,
          maximum: MAX_TIMEOUT_SECONDS,
          description: `Optional timeout in seconds (maximum: ${MAX_TIMEOUT_SECONDS})`,
        },
      },
    },
    execute: pinnedExecute(ctx, net),
  };
}

function pinnedExecute(ctx: Pick<Plugin.Context, "permission">, net: Net): Info["execute"] {
  return async (input, context) => {
    // The schema above has already checked the input.
    const fields: { url: string; format?: Format; timeout?: number } = input;
    const url = fields.url.split("#")[0];
    const format: Format = fields.format ?? "markdown";
    checkUrl(url);
    const invocation = {
      sessionID: context.sessionID,
      agent: context.agent,
      source: { type: "tool" as const, messageID: context.messageID, id: context.id },
    };
    await ctx.permission.assert({
      ...invocation,
      action: "webfetch",
      resources: [url],
      save: site(url),
      metadata: { ...fields },
    });
    const page = await pinnedFetch(url, {
      ...net,
      format,
      timeoutMs: Math.min(fields.timeout ?? DEFAULT_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS) * 1000,
      signal: context.signal,
      check: (next) =>
        ctx.permission.assert({
          ...invocation,
          action: "webfetch",
          resources: [next],
          metadata: { ...fields, url: next },
        }),
    });
    const output = await convertPage(page, format);
    return {
      // No `output`: OpenCode refuses one from a tool that declares no output schema.
      content: output,
      metadata: { contentType: page.contentType },
    };
  };
}
