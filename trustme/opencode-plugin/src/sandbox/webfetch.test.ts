import { afterAll, beforeAll, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { gzipSync } from "node:zlib";
import type { Plugin } from "@opencode/plugin";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import { standIn } from "../stand-in";
import { NOT_PUBLIC, type Net, privateAddress } from "./network";
import { FetchRefused, htmlToMarkdown, pinnedFetch, webfetchTool } from "./webfetch";

let server: Server;
let port = 0;
const seen: { path: string; host: string }[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    seen.push({ path: request.url ?? "", host: request.headers.host ?? "" });
    const path = request.url ?? "";
    if (path === "/page") {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(
        '<html><head><title>x</title><script>alert(1)</script></head><body><h1>Tea</h1><p>Green &amp; <a href="/more">black</a>.</p><ul><li>one</li><li>two</li></ul></body></html>',
      );
    } else if (path === "/gzip") {
      response.setHeader("content-type", "text/plain");
      response.setHeader("content-encoding", "gzip");
      response.end(gzipSync("packed\n"));
    } else if (path === "/to-inside") {
      response.statusCode = 302;
      response.setHeader("location", `http://inside.example:${port}/page`);
      response.end();
    } else if (path === "/to-page") {
      response.statusCode = 301;
      response.setHeader("location", "/page");
      response.end();
    } else if (path === "/loop") {
      response.statusCode = 302;
      response.setHeader("location", "/loop");
      response.end();
    } else if (path === "/picture") {
      response.setHeader("content-type", "image/png");
      response.end(Buffer.from([0x89, 0x50]));
    } else if (path === "/slow") {
      // Never answers.
    } else {
      response.statusCode = 404;
      response.end("no\n");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("the test server has no port");
  port = address.port;
});

afterAll(() => server.closeAllConnections());

/**
 * The test server is on 127.0.0.1, so here only that address counts as public. pin.example answers it once and an
 * address on the home network after that, as a name made to slip past a check would; steady.example always answers it.
 */
function net(): Net & { lookups: string[] } {
  const lookups: string[] = [];
  return {
    lookups,
    blocked: (address) => address !== "127.0.0.1" && privateAddress(address),
    resolveHost: async (host) => {
      lookups.push(host);
      if (host === "pin.example")
        return [
          {
            address:
              lookups.filter((name) => name === host).length === 1 ? "127.0.0.1" : "192.168.50.7",
          },
        ];
      if (host === "steady.example") return [{ address: "127.0.0.1" }];
      if (host === "inside.example") return [{ address: "192.168.50.7" }];
      throw new Error("ENOTFOUND");
    },
  };
}

const base = () => `http://pin.example:${port}`;

test("a fetch connects to the address it checked, and the page keeps its name", async () => {
  const fake = net();
  seen.length = 0;
  const page = await pinnedFetch(`${base()}/gzip`, { ...fake, format: "text", timeoutMs: 5000 });
  expect(page.text).toBe("packed\n");
  expect(fake.lookups).toEqual(["pin.example"]);
  expect(seen).toEqual([{ path: "/gzip", host: `pin.example:${port}` }]);
  // The name now answers a home address: refused before connecting.
  await expect(
    pinnedFetch(`${base()}/gzip`, { ...fake, format: "text", timeoutMs: 5000 }),
  ).rejects.toThrow(NOT_PUBLIC);
});

test("every redirect is asked about, checked and pinned again", async () => {
  const fake = net();
  const asked: string[] = [];
  const check = async (url: string) => {
    asked.push(url);
  };
  const refused = await pinnedFetch(`${base()}/to-inside`, {
    ...fake,
    format: "text",
    timeoutMs: 5000,
    check,
  }).catch((error: Error) => error);
  expect(refused).toBeInstanceOf(FetchRefused);
  expect(refused instanceof Error && refused.message).toBe(NOT_PUBLIC);
  expect(asked).toEqual([`http://inside.example:${port}/page`]);
  // A redirect the permission refuses stops there.
  const denied = pinnedFetch(`http://127.0.0.1:${port}/to-page`, {
    ...net(),
    format: "text",
    timeoutMs: 5000,
    check: async () => {
      throw new Error("denied by rule");
    },
  });
  await expect(denied).rejects.toThrow("denied by rule");
  await expect(
    pinnedFetch(`http://127.0.0.1:${port}/loop`, { ...net(), format: "text", timeoutMs: 5000 }),
  ).rejects.toThrow("Too many redirects");
});

test("credentials, other schemes, pictures, errors and slow pages are refused", async () => {
  const fetchOf = (url: string, timeoutMs = 5000) =>
    pinnedFetch(url, { ...net(), format: "markdown", timeoutMs });
  await expect(fetchOf(`http://user:pw@127.0.0.1:${port}/page`)).rejects.toThrow("credentials");
  await expect(fetchOf("file:///etc/passwd")).rejects.toThrow("http:// or https://");
  await expect(fetchOf("http://localhost/")).rejects.toThrow(NOT_PUBLIC);
  await expect(fetchOf(`http://127.0.0.1:${port}/picture`)).rejects.toThrow("image content type");
  await expect(fetchOf(`http://127.0.0.1:${port}/missing`)).rejects.toThrow("answered 404");
  await expect(fetchOf("http://unknown.example/")).rejects.toThrow("Couldn't find unknown.example");
  const started = Date.now();
  await expect(fetchOf(`http://127.0.0.1:${port}/slow`, 300)).rejects.toThrow("Request timed out");
  expect(Date.now() - started).toBeLessThan(3000);
});

test("HTML becomes Markdown or text without scripts, links made absolute", async () => {
  const html =
    '<head><style>p{}</style></head><h2>Menu</h2><p>Tea &amp; <a href="/cake">cake</a><br>today</p><script>x()</script><pre>a  b</pre>';
  expect(await htmlToMarkdown(html, "https://example.com/x")).toBe(
    "## Menu\n\nTea & [cake](https://example.com/cake)\ntoday\n\n```\na  b\n```",
  );
  expect(await htmlToMarkdown(html, "https://example.com/x", true)).toBe(
    "Menu\n\nTea & cake\ntoday\n\na  b",
  );
});

const steady = () => `http://steady.example:${port}`;

test("the tool asks the permission for the page and every redirect, and returns the page", async () => {
  const asked: unknown[] = [];
  const { execute } = webfetchTool(
    standIn<Pick<Plugin.Context, "permission">>({
      permission: {
        assert: async (input: unknown) => {
          asked.push(input);
        },
      },
    }),
    net(),
  );
  const result = await execute(
    { url: `${steady()}/to-page#top`, format: "markdown" },
    standIn<ToolContext>({
      sessionID: "ses_1",
      agent: "alpha",
      messageID: "msg_1",
      id: "call_1",
      signal: new AbortController().signal,
    }),
  );
  expect(result.content).toBe(`# Tea\n\nGreen & [black](${steady()}/more).\n\n- one\n- two`);
  // OpenCode fails a result with an output when the tool declares no output schema.
  expect(result).not.toHaveProperty("output");
  expect(result.metadata).toEqual({ contentType: "text/html; charset=utf-8" });
  expect(asked).toEqual([
    {
      sessionID: "ses_1",
      agent: "alpha",
      source: { type: "tool", messageID: "msg_1", id: "call_1" },
      action: "webfetch",
      resources: [`${steady()}/to-page`],
      save: [steady(), `${steady()}/*`],
      metadata: { url: `${steady()}/to-page#top`, format: "markdown" },
    },
    {
      sessionID: "ses_1",
      agent: "alpha",
      source: { type: "tool", messageID: "msg_1", id: "call_1" },
      action: "webfetch",
      resources: [`${steady()}/page`],
      metadata: { url: `${steady()}/page`, format: "markdown" },
    },
  ]);
});
