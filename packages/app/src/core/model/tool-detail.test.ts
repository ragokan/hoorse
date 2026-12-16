import { describe, expect, test } from "nsh/test";
import type { AssistantTool } from "../types";
import { openCodeToolDetail } from "./tool-detail";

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
