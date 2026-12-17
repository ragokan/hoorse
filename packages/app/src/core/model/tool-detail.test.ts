import { describe, expect, test } from "nsh/test";
import type { AssistantTool } from "../types";
import { mediaWake, openCodeToolDetail } from "./tool-detail";

function readTool(output: string, offset?: number): AssistantTool {
  return {
    id: "call_read",
    type: "tool",
    name: "read",
    time: { created: 1 },
    state: {
      status: "completed",
      input: { path: "src/file.ts", ...(offset !== undefined ? { offset } : {}) },
      content: [{ type: "text", text: output }],
      metadata: {},
    },
  } as unknown as AssistantTool;
}

describe("read tool detail", () => {
  test("strips numbered line prefixes, keeping unnumbered lines and one optional space", () => {
    const output = [
      "Read file src/file.ts, lines 5-8",
      "5: const a = 1;",
      "6:const b = 2;",
      "7:",
      "8:  const d = 4;",
      "note: unnumbered",
    ].join("\n");
    const detail = openCodeToolDetail(readTool(output, 5), output);
    expect(detail).toMatchObject({
      type: "read",
      filePath: "src/file.ts",
      offset: 5,
      content: "const a = 1;\nconst b = 2;\n\n const d = 4;\nnote: unnumbered",
    });
  });

  test("reads many lines without constructing a RegExp per line", () => {
    const lines = Array.from({ length: 2000 }, (_, index) => `${index + 1}: line ${index + 1}`);
    const output = `Read file src/big.ts, lines 1-2000\n${lines.join("\n")}`;
    const OriginalRegExp = RegExp;
    let constructions = 0;
    (globalThis as { RegExp: typeof RegExp }).RegExp = function (this: unknown, pattern: string | RegExp, flags?: string) {
      constructions += 1;
      return new OriginalRegExp(pattern, flags);
    } as unknown as typeof RegExp;
    let detail: ReturnType<typeof openCodeToolDetail>;
    try {
      detail = openCodeToolDetail(readTool(output), output);
    } finally {
      (globalThis as { RegExp: typeof RegExp }).RegExp = OriginalRegExp;
    }
    expect(constructions).toBe(0);
    expect(detail.type === "read" && detail.content?.startsWith("line 1\nline 2")).toBe(true);
  });
});

describe("generated image notice", () => {
  const notice = (body: string): any => ({
    id: "msg_job",
    type: "synthetic",
    time: { created: 1 },
    metadata: { source: "generate_image", jobID: "image_1", state: "completed" },
    text: `<background-result kind="image" id="image_1" state="completed">\n${body}\n</background-result>`,
  });
  const paths = (body: string) => (mediaWake(notice(body))?.detail as { paths: string[] } | undefined)?.paths;
  const read = "Use the read tool on these paths to view the images.";

  test("one saved image", () => {
    expect(paths("Image request finished. Saved image: /w/cat.png (gw/img).\nUse the read tool on this path to view the image.")).toEqual(["/w/cat.png"]);
  });

  // OpenCode 2.6.0 saves every image a model returns: the others go beside the first with -1, -2, …
  test("every saved image, each with its own format, even when a path holds a comma", () => {
    expect(paths(`Image request finished. Saved 3 images: /w/a, b.png, /w/a, b-1.webp, /w/a, b-2.png (gw/img).\n${read}`)).toEqual([
      "/w/a, b.png",
      "/w/a, b-1.webp",
      "/w/a, b-2.png",
    ]);
  });

  test("a list that does not follow the first path's stem reads as no files, so the text shows", () => {
    const body = `Image request finished. Saved 2 images: /w/a.png, /w/other.png (gw/img).\n${read}`;
    expect(paths(body)).toEqual([]);
    expect((mediaWake(notice(body))?.detail as { output?: string }).output).toBe(body);
  });
});
