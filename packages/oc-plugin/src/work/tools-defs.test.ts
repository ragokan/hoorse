import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createWorkTools } from "./tools.js";

const ctx = {
  location: { directory: "/tmp/does-not-exist" },
  agent: { list: async () => [] },
} as never;

const TOOLS = createWorkTools(ctx);
const byName = (name: string) => TOOLS.find((tool) => tool.name === name)!;
const schema = (tool: (typeof TOOLS)[number]) =>
  tool.input as unknown as {
    type: string;
    additionalProperties: boolean;
    required: string[];
    properties: Record<string, Record<string, unknown>>;
  };

test("createWorkTools exposes the four direct tools with their descriptions", () => {
  expect(TOOLS.map((tool) => tool.name)).toEqual([
    "needs_user",
    "needs_user_done",
    "work_link",
    "work_unlink",
  ]);
  for (const tool of TOOLS) expect(tool.options).toEqual({ codemode: false });
  expect(byName("needs_user").description).toBe(
    "Flag something only the user can do or decide (an approval, a choice, a credential, a manual step) and keep working. It stays in the user's Work card until resolved. If you can't continue without the answer, use the question tool instead. Call needs_user_done when it is answered or no longer applies.",
  );
  for (const tool of TOOLS) {
    expect(tool.description.trim().length).toBeGreaterThan(0);
    expect(schema(tool).type).toBe("object");
    expect(schema(tool).additionalProperties).toBe(false);
  }
  expect(schema(byName("needs_user")).required).toEqual(["title"]);
  expect(schema(byName("needs_user_done")).required).toEqual(["id"]);
  expect(schema(byName("work_link")).required).toEqual(["ref"]);
  expect(schema(byName("work_unlink")).required).toEqual(["ref"]);
});

test("work_link describes and declares the watch input", () => {
  const description = byName("work_link").description;
  expect(description).toContain("issues take comment and close");
  expect(description).toContain("[] stops watching");
  expect(description).toContain("at most every 5 minutes");
  const watch = schema(byName("work_link")).properties.watch;
  expect(watch).toMatchObject({
    type: "array",
    items: { enum: ["checks", "review", "comment", "merge", "close"] },
    uniqueItems: true,
  });
  expect(typeof watch!.description).toBe("string");
  expect((watch!.description as string).length).toBeGreaterThan(0);
  // work_unlink's input is unchanged.
  expect(Object.keys(schema(byName("work_unlink")).properties)).toEqual(["ref"]);
});

test("createWorkTools is wired into the plugin next to createPeerTools", () => {
  const source = readFileSync(join(import.meta.dir, "../index.ts"), "utf8");
  expect(source).toContain("...createPeerTools(ctx), ...createWorkTools(ctx)");
});
