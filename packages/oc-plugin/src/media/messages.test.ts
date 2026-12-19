import { expect, test } from "bun:test";
import type { SessionRequestMessage } from "@opencode/plugin/promise/session";
import { photoPng } from "./fixtures/png";
import { budgetMessages } from "./messages";
import { isRecord } from "../shared/record";

const MB = 1024 * 1024;

/** The value at a path of keys and indexes, for reading nested request JSON in assertions. */
const at = (value: unknown, ...path: (string | number)[]): unknown =>
  path.reduce<unknown>((node, key) => {
    if (Array.isArray(node) && typeof key === "number") return node[key];
    if (isRecord(node)) return node[key];
    throw new Error("Expected a request object or array");
  }, value);

/** The shape of OpenCode's media asset the budget relies on. */
class Asset {
  readonly source: { type: "base64"; data: string; mediaType: string };
  readonly info?: { name: string; format?: string };
  readonly native?: { fixture: { a: number } };
  constructor(input: Pick<Asset, "source" | "info" | "native">) {
    this.source = input.source;
    this.info = input.info;
    this.native = input.native;
  }
  get mediaType() {
    return this.source.mediaType;
  }
  get kind() {
    return "image" as const;
  }
  get expiresAt() {
    return undefined;
  }
  inline() {
    const { data, mediaType } = this.source;
    return { mediaType, base64: data, dataUrl: `data:${mediaType};base64,${data}` };
  }
  toJSON() {
    return { source: this.source, info: this.info, native: this.native };
  }
}

const attached = (mime: string, data: string, filename = "design.png") => ({
  type: "media" as const,
  media: new Asset({
    source: { type: "base64", data, mediaType: mime },
    info: { name: "design" },
    native: { fixture: { a: 1 } },
  }),
  filename,
});
const shot = (id: string, mime: string, data: string): SessionRequestMessage[] => [
  { role: "assistant", content: [{ type: "tool-call", id, name: "shot", input: {} }] },
  {
    role: "tool",
    content: [
      {
        type: "tool-result",
        id,
        name: "shot",
        result: {
          type: "content",
          value: [
            { type: "text", text: id },
            { type: "file", uri: `data:${mime};base64,${data}`, mime, name: `${id}.png` },
          ],
        },
      },
    ],
  },
];
const conversation = (...messages: (SessionRequestMessage | SessionRequestMessage[])[]) =>
  messages.flat();
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

test("older images become notes and the stored messages are not touched", async () => {
  // GIFs are never re-encoded, so the sizes stay exact.
  const big = "A".repeat(3 * MB);
  const messages = conversation(
    {
      role: "user",
      content: [{ type: "text", text: "Match the design" }, attached("image/gif", "A".repeat(MB))],
    },
    shot("a", "image/gif", big),
    shot("b", "image/gif", big),
    shot("c", "image/gif", big),
    shot("d", "image/gif", big),
  );
  const stored = structuredClone(messages.map((message) => message.content));
  const original = [...messages];
  expect(await budgetMessages(messages)).toEqual({
    removed: 2,
    before: 13 * MB,
    after: 7 * MB,
  });
  const text = JSON.stringify(messages);
  // Passing TRIM_ABOVE cuts back to TRIM_TO; the prompt's attachment is protected.
  expect(text).toContain("screenshot removed to keep the request small: shot, a.png");
  expect(text).toContain("screenshot removed to keep the request small: shot, b.png");
  expect(text).not.toContain("shot, c.png;");
  expect(text).not.toContain("design.png;");
  expect(messages[0]).toBe(original[0]);
  expect(messages[2]).not.toBe(original[2]);
  expect(original.map((message) => message.content)).toEqual(stored);
});

test("an attachment outside the current turn is replaced with its own note", async () => {
  const big = "A".repeat(5 * MB);
  const messages = conversation(
    { role: "user", content: [{ type: "text", text: "Look" }, attached("image/gif", big)] },
    { role: "assistant", content: [{ type: "text", text: "Seen" }] },
    {
      role: "user",
      content: [{ type: "text", text: "And this" }, attached("image/gif", big, "second.gif")],
    },
  );
  await budgetMessages(messages);
  expect(at(messages, 0, "content", 1)).toEqual({
    type: "text",
    text: "[image removed to keep the request small: design.png; ask the user to attach it again if you need it]",
  });
});

test("images are downscaled in the copy the model gets", async () => {
  const png = base64(photoPng(2400, 600));
  const messages = conversation(
    { role: "user", content: [{ type: "text", text: "Look" }, attached("image/png", png)] },
    shot("a", "image/png", png),
  );
  const result = await budgetMessages(messages);
  expect(result?.removed).toBe(0);
  const media = at(messages, 0, "content", 1, "media");
  if (!(media instanceof Asset)) throw new Error("Expected media asset");
  expect(media).toBeInstanceOf(Asset);
  expect(media.native).toEqual({ fixture: { a: 1 } });
  expect(media.info).toEqual({ name: "design" });
  expect(media.source.mediaType).toBe("image/jpeg");
  const file = at(messages, 2, "content", 0, "result", "value", 1);
  expect(file).toMatchObject({ mime: "image/jpeg", name: "a.png" });
  expect(at(file, "uri")).toStartWith("data:image/jpeg;base64,");
});
