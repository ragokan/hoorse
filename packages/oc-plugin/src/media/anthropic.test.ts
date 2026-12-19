import { expect, test } from "bun:test";
import { budgetBody } from "./anthropic";
import { NotJson } from "./json-spans";
import { isRecord } from "../shared/record";

const MB = 1024 * 1024;

/** The value at a path of keys and indexes, for reading nested request JSON in assertions. */
const at = (value: unknown, ...path: (string | number)[]): unknown =>
  path.reduce<unknown>((node, key) => {
    if (Array.isArray(node) && typeof key === "number") return node[key];
    if (isRecord(node)) return node[key];
    throw new Error("Expected a request object or array");
  }, value);
const image = (bytes: number, extra: Record<string, unknown> = {}) => ({
  type: "image",
  source: { type: "base64", media_type: "image/png", data: "A".repeat(bytes) },
  ...extra,
});
const call = (id: string, name: string) => ({
  role: "assistant",
  content: [{ type: "tool_use", id, name, input: {} }],
});
const result = (id: string, content: unknown[]) => ({
  role: "user",
  content: [{ type: "tool_result", tool_use_id: id, content }],
});

function body(last = 3 * MB) {
  return {
    model: "claude",
    messages: [
      { role: "user", content: [{ type: "text", text: "Fix the layout" }, image(MB)] },
      call("t1", "mcp__opencode__browser_screenshot"),
      result("t1", [image(3 * MB)]),
      call("t2", "read"),
      result("t2", [
        { type: "text", text: "a.png" },
        image(3 * MB, { cache_control: { type: "ephemeral" } }),
      ]),
      call("t3", "mcp__opencode__browser_screenshot"),
      result("t3", [image(last)]),
    ],
  };
}

/** The request after the budget, parsed, with the budget's result. */
async function trim(request: { messages: unknown[] }, hard = false) {
  const done = await budgetBody(JSON.stringify(request), { hard });
  return { result: done?.result, request: done && JSON.parse(done.text) };
}

test("a request under the budget is left alone", async () => {
  expect((await trim(body(MB / 2))).result).toBeUndefined();
});

test("older tool images become a note that names the tool and keeps the cache breakpoint", async () => {
  const { result: summary, request } = await trim(body());
  expect(summary).toEqual({ removed: 2, before: 10 * MB, after: 4 * MB });
  const messages = request.messages;
  // The prompt that started the turn and the newest tool result are protected.
  expect(at(messages, 0, "content", 1, "type")).toBe("image");
  expect(at(messages, 6, "content", 0, "content", 0, "type")).toBe("image");
  expect(at(messages, 2, "content", 0, "content")).toEqual([
    {
      type: "text",
      text: "[screenshot removed to keep the request small: browser_screenshot; take or read it again if you need it]",
    },
  ]);
  expect(at(messages, 4, "content", 0, "content", 1)).toEqual({
    type: "text",
    text: "[screenshot removed to keep the request small: read; take or read it again if you need it]",
    cache_control: { type: "ephemeral" },
  });
});

test("an attached image outside the current turn is trimmed with its own note", async () => {
  const request = body();
  request.messages.push(
    { role: "assistant", content: [{ type: "text", text: "Done" }] },
    {
      role: "user",
      content: [{ type: "text", text: "Next" }],
    },
  );
  const trimmed = (await trim(request)).request;
  expect(at(trimmed.messages, 0, "content", 1)).toEqual({
    type: "text",
    text: "[image removed to keep the request small: attached image; ask the user to attach it again if you need it]",
  });
});

test("a hard trim keeps the newest two images and the prompt's", async () => {
  const { result: summary, request } = await trim(body(MB / 2), true);
  expect(summary).toMatchObject({ removed: 1 });
  expect(JSON.stringify(request).match(/"type":"image"/g)).toHaveLength(3);
});

test("a checkpoint's documents hold history, and their images are trimmed first", async () => {
  const doc = (n: number) => ({
    type: "document",
    source: { type: "content", content: [image(n)] },
  });
  const request = {
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: "<conversation-checkpoint>" }, doc(MB), doc(MB)],
      },
      call("t1", "shot"),
      result("t1", [image(MB)]),
    ],
  };
  const { request: trimmed } = await trim(request, true);
  const content: {
    type: string;
    source?: { content: { type: string }[] };
  }[] = trimmed.messages[0].content;
  // The older document's image went; the newer one and the tool result's are the newest two.
  expect(content.map((block) => block.source?.content[0]!.type ?? block.type)).toEqual([
    "text",
    "text",
    "image",
  ]);
  expect(at(trimmed.messages, 2, "content", 0, "content", 0, "type")).toBe("image");
});

test("only the replaced images change; every other byte stays as it came", async () => {
  const text = JSON.stringify(body()).replace(
    '"model":"claude"',
    '"model":"claude","n":1234567890123456789,"f":1.0,"s":"\\u00e9\\/","z":null',
  );
  const done = await budgetBody(text);
  expect(done!.text.startsWith('{"model":"claude","n":1234567890123456789,"f":1.0,')).toBe(true);
  for (const kept of ['"n":1234567890123456789,"f":1.0,"s":"\\u00e9\\/","z":null'])
    expect(done!.text).toContain(kept);
  expect(done!.text.length).toBeLessThan(text.length);
});

test("text that is not JSON is refused", async () => {
  await expect(budgetBody('{"type":"image"} trailing')).rejects.toBeInstanceOf(NotJson);
  expect(await budgetBody("not an image request")).toBeUndefined();
});
