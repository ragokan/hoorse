import { expect, test } from "bun:test";
import { TRIM_ABOVE } from "./budget";
import { photoPng } from "./fixtures/png";
import { isRecord } from "../shared/record";
import { imageBudgetFetch } from "./upstream";

const MB = 1024 * 1024;
const MESSAGES = "https://api.anthropic.com/v1/messages?beta=true";

function request(images: number, bytes: number) {
  const messages: unknown[] = [
    { role: "user", content: [{ type: "text", text: "Check the page" }] },
  ];
  for (let index = 0; index < images; index++)
    messages.push(
      {
        role: "assistant",
        content: [{ type: "tool_use", id: `t${index}`, name: "shot", input: {} }],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: `t${index}`,
            content: [
              {
                type: "image",
                source: { type: "base64", media_type: "image/png", data: "A".repeat(bytes) },
              },
            ],
          },
        ],
      },
    );
  const body = new TextEncoder().encode(JSON.stringify({ model: "claude", messages }));
  return {
    method: "POST",
    headers: { "content-length": String(body.length) },
    body,
  } satisfies RequestInit;
}

function upstream(...statuses: number[]) {
  const sent: { url: string; body: string; length: string | null }[] = [];
  const fetch = imageBudgetFetch(async (input, init) => {
    if (!(init?.body instanceof Uint8Array)) throw new Error("Expected request bytes");
    sent.push({
      url: input instanceof Request ? input.url : input.toString(),
      body: new TextDecoder().decode(init.body),
      length: new Headers(init?.headers).get("content-length"),
    });
    return new Response("{}", { status: statuses.shift() ?? 200 });
  });
  return { sent, fetch };
}

const notes = (body: string) =>
  body.match(/screenshot removed to keep the request small: shot;/g)?.length ?? 0;
const images = (body: string) => body.match(/"type":"image"/g)?.length ?? 0;

test("a Messages request within the budget goes upstream as it came", async () => {
  const { sent, fetch } = upstream();
  const init = request(3, MB);
  await fetch(MESSAGES, init);
  expect(sent).toEqual([
    { url: MESSAGES, body: new TextDecoder().decode(init.body), length: String(init.body.length) },
  ]);
});

test("a Messages request over the budget goes with its oldest images as notes", async () => {
  const { sent, fetch } = upstream();
  expect((await fetch(MESSAGES, request(4, 3 * MB))).status).toBe(200);
  expect(sent).toHaveLength(1);
  expect(notes(sent[0].body)).toBe(2);
  expect(images(sent[0].body)).toBe(2);
  expect(Number(sent[0].length)).toBe(new TextEncoder().encode(sent[0].body).length);
});

test("a request refused with 413 is sent once more with only the newest images", async () => {
  const { sent, fetch } = upstream(413, 413);
  expect((await fetch(MESSAGES, request(3, MB))).status).toBe(413);
  expect(sent.map((entry) => [notes(entry.body), images(entry.body)])).toEqual([
    [0, 3],
    [1, 2],
  ]);
});

test("a 413 that a hard trim cannot shrink is returned", async () => {
  const { sent, fetch } = upstream(413);
  expect((await fetch(MESSAGES, request(2, MB))).status).toBe(413);
  expect(sent).toHaveLength(1);
});

test("other requests pass through untouched", async () => {
  const { sent, fetch } = upstream(413);
  const init = request(4, 3 * MB);
  expect((await fetch("https://api.anthropic.com/v1/files", init)).status).toBe(413);
  await fetch(MESSAGES, { ...init, body: new TextEncoder().encode("{".repeat(9 * MB)) });
  expect(sent.map((entry) => entry.body.length)).toEqual([init.body.length, 9 * MB]);
});

// --- review fixes ---

type Json = Record<string, unknown>;
const png = (bytes: number): Json => ({
  type: "image",
  source: { type: "base64", media_type: "image/png", data: "A".repeat(bytes) },
});
const shotPair = (id: string, content: unknown[]): Json[] => [
  { role: "assistant", content: [{ type: "tool_use", id, name: "shot", input: {} }] },
  { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] },
];
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
/** Base64 characters of every image block in a request, wherever it sits. */
function imageSizes(node: unknown): number[] {
  if (Array.isArray(node)) return node.flatMap(imageSizes);
  if (!isRecord(node)) return [];
  const { type, source } = node;
  if (type === "image" && isRecord(source) && typeof source.data === "string")
    return [source.data.length];
  return Object.values(node).flatMap(imageSizes);
}
const total = (sizes: number[]) => sizes.reduce((sum, size) => sum + size, 0);

/** claude-agent's checkpoint: history images wrapped as documents, then the live request. */
function checkpointRequest(documents: number, tail: number, size = MB) {
  const doc = () => ({ type: "document", source: { type: "content", content: [png(size)] } });
  return [
    {
      role: "user",
      content: [
        { type: "text", text: "<conversation-checkpoint>" },
        ...Array.from({ length: documents }, doc),
        { type: "text", text: "</conversation-checkpoint>" },
        { type: "text", text: "continue" },
      ],
    },
    ...Array.from({ length: tail }, (_, index) => shotPair(`t${index}`, [png(3 * MB)])).flat(),
  ];
}

test("images inside a checkpoint's documents are budgeted like any other", async () => {
  // 30 MB of history and 12 MB of screenshots, all behind documents or tool results.
  const { sent, fetch } = upstream();
  const init = { method: "POST", body: encode({ model: "m", messages: checkpointRequest(30, 4) }) };
  expect((await fetch(MESSAGES, init)).status).toBe(200);
  const body: { messages: { content: Json[] }[] } = JSON.parse(sent[0].body);
  expect(total(imageSizes(body))).toBeLessThanOrEqual(TRIM_ABOVE);
  // The documents stay documents, now holding a note.
  const documents = body.messages[0].content.filter((b) => b.type === "document");
  expect(documents).toHaveLength(30);
  expect(JSON.stringify(documents[0])).toContain("image removed to keep the request small");
});

test("a request refused as too large drops a checkpoint's document images first", async () => {
  const { sent, fetch } = upstream(413, 200);
  const init = {
    method: "POST",
    body: encode({ model: "m", messages: checkpointRequest(30, 1, 1000) }),
  };
  expect((await fetch(MESSAGES, init)).status).toBe(200);
  expect(sent.map((entry) => imageSizes(JSON.parse(entry.body)).length)).toEqual([31, 2]);
});

test("a hard trim keeps the images of the newest user message", async () => {
  const { sent, fetch } = upstream(413, 200);
  const messages = [
    ...shotPair("a", [png(1000), png(1000)]),
    {
      role: "user",
      content: [
        { type: "text", text: "look at these" },
        png(1000),
        png(1000),
        png(1000),
        png(1000),
      ],
    },
  ];
  await fetch(MESSAGES, { method: "POST", body: encode({ model: "m", messages }) });
  expect(sent).toHaveLength(2);
  // Two from the tool result go; all four the user just attached stay.
  expect(imageSizes(JSON.parse(sent[1].body))).toHaveLength(4);
});

test("a body is edited only where an image was, every other byte as it came", async () => {
  const text = JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }] })
    .replace('"model"', '"n":1234567890123456789,"f":1.0,"e":"\\u00e9\\/\\"","model"')
    .replace(
      '"messages":[',
      `"messages":[ { "role" : "user" , "content" : [null, 7, "x"] },${JSON.stringify(shotPair("t", [png(5 * MB)])).slice(1, -1)},${JSON.stringify(shotPair("u", [png(5 * MB)])).slice(1, -1)},`,
    );
  const { sent, fetch } = upstream();
  await fetch(MESSAGES, { method: "POST", body: new TextEncoder().encode(text) });
  const body = sent[0].body;
  expect(body).not.toBe(text);
  for (const kept of [
    '"n":1234567890123456789,"f":1.0,"e":"\\u00e9\\/\\"",',
    '{ "role" : "user" , "content" : [null, 7, "x"] }',
  ])
    expect(body).toContain(kept);
  expect(body).toContain("screenshot removed to keep the request small");
});

test("a request the trim fails on goes upstream untouched and is reported once", async () => {
  const warnings: Record<string, unknown>[] = [];
  const sent: Uint8Array[] = [];
  const fetch = imageBudgetFetch(
    async (_input, init) => {
      if (!(init?.body instanceof Uint8Array)) throw new Error("Expected request bytes");
      sent.push(init.body);
      return new Response("{}");
    },
    { warn: (entry) => warnings.push(entry), debug: () => {} },
  );
  // A role with an escape JSON does not have, beside images that pass the budget.
  const messages = JSON.stringify([
    ...shotPair("a", [png(5 * MB)]),
    ...shotPair("b", [png(5 * MB)]),
  ]);
  const body = new TextEncoder().encode(`{"messages":${messages.replace('"user"', '"us\\q"')}}`);
  for (let again = 0; again < 2; again++) await fetch(MESSAGES, { method: "POST", body });
  expect(sent).toEqual([body, body]);
  expect(warnings.map((entry) => entry.code)).toEqual(["media.budget_failed"]);
});

test("a null block in a message is not an error", async () => {
  const { sent, fetch } = upstream();
  const messages = [
    { role: "user", content: [null] },
    ...shotPair("a", [png(5 * MB)]),
    ...shotPair("b", [png(5 * MB)]),
  ];
  expect((await fetch(MESSAGES, { method: "POST", body: encode({ messages }) })).status).toBe(200);
  expect(imageSizes(JSON.parse(sent[0].body))).toHaveLength(1);
});

test("a body that is not JSON, not UTF-8 or compressed passes through, noted once at debug", async () => {
  const skipped: Record<string, unknown>[] = [];
  const sent: Uint8Array[] = [];
  const fetch = imageBudgetFetch(
    async (_input, init) => {
      if (!(init?.body instanceof Uint8Array)) throw new Error("Expected request bytes");
      sent.push(init.body);
      return new Response("{}");
    },
    { warn: () => {}, debug: (entry) => skipped.push(entry) },
  );
  const valid = encode({
    messages: [...shotPair("a", [png(5 * MB)]), ...shotPair("b", [png(5 * MB)])],
  });
  const invalid = new Uint8Array([...valid.slice(0, 40), 0xff, 0xfe, ...valid.slice(40)]);
  const inputs: [Uint8Array<ArrayBuffer>, Record<string, string>][] = [
    [new TextEncoder().encode('{"type":"image"} then more'.repeat(1000)), {}],
    [new TextEncoder().encode('{"type":"image"' + "{".repeat(100)), {}],
    [invalid, {}],
    [valid, { "content-encoding": "gzip" }],
  ];
  for (const [body, headers] of inputs) await fetch(MESSAGES, { method: "POST", headers, body });
  expect(sent).toEqual(inputs.map(([body]) => body));
  expect(skipped.map((entry) => entry.reason)).toEqual(["not-json", "compressed"]);
});

test("a Claude request's screenshots are downscaled in the transport, the same at every step", async () => {
  const big = Buffer.from(photoPng(1700, 300)).toString("base64");
  const shot = (id: string) =>
    shotPair(id, [
      { type: "image", source: { type: "base64", media_type: "image/png", data: big } },
    ]);
  const { sent, fetch } = upstream();
  const first = {
    method: "POST",
    body: encode({ messages: [{ role: "user", content: "go" }, ...shot("a")] }),
  };
  const second = {
    method: "POST",
    body: encode({ messages: [{ role: "user", content: "go" }, ...shot("a"), ...shot("b")] }),
  };
  await fetch(MESSAGES, first);
  await fetch(MESSAGES, second);
  interface ImageBlock {
    source: { media_type: string; data: string };
  }
  interface Parsed {
    messages: { content: { content: ImageBlock[] }[] }[];
  }
  const [one, two] = sent.map((entry): Parsed => JSON.parse(entry.body));
  const image = (parsed: Parsed, at: number) => parsed.messages[at].content[0].content[0];
  expect(image(one, 2).source.media_type).toBe("image/jpeg");
  const { width } = await new Bun.Image(
    Buffer.from(image(one, 2).source.data, "base64"),
  ).metadata();
  expect(width).toBe(1568);
  // The earlier screenshot goes out byte for byte as it did a step before.
  expect(image(two, 2).source.data).toBe(image(one, 2).source.data);
  expect(image(two, 4).source.data).toBe(image(one, 2).source.data);
}, 30_000);
