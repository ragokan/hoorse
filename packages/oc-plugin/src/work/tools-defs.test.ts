import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createWorkTools, WORK_TOOL_NAMES } from "./tools.js";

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

test("createWorkTools exposes the three direct tools with their descriptions", () => {
  expect(TOOLS.map((tool) => tool.name)).toEqual([
    "needs_user",
    "needs_user_done",
    "edit_work_items",
  ]);
  expect(TOOLS.map((tool) => tool.name)).toEqual([...WORK_TOOL_NAMES]);
  for (const tool of TOOLS) expect(tool.options).toEqual({ codemode: false });
  expect(byName("needs_user").description).toBe(
    "Put something the user really needs to read or do in the Attention section of their Work card, and keep working: a sign-in, a secret, a manual step, or a finding that changes their plan. It sends no notification and shows no badge, so use it rarely. It stays until resolved. Never for questions or progress: ask with the question tool. Call needs_user_done when it is done or no longer applies.",
  );
  for (const tool of TOOLS) {
    expect(tool.description.trim().length).toBeGreaterThan(0);
    expect(schema(tool).type).toBe("object");
    expect(schema(tool).additionalProperties).toBe(false);
  }
  expect(schema(byName("needs_user")).required).toEqual(["title"]);
  expect(schema(byName("needs_user_done")).required).toEqual(["id"]);
  // Every part of an edit is optional: a call may only add or only remove.
  expect(schema(byName("edit_work_items")).required).toBeUndefined();
});

test("edit_work_items describes and declares its add, remove and watch inputs", () => {
  const description = byName("edit_work_items").description;
  expect(description).toContain("issue: comment, close");
  expect(description).toContain("[] stops it");
  expect(description).toContain("at most every 5 minutes");
  expect(description).toContain("everything nested under them");
  // The ref forms are said once, here, not on every field of the schema.
  expect(description).toContain("#123, owner/repo#123 or a GitHub URL");
  expect(description.length).toBeLessThan(760);
  const { add, remove } = schema(byName("edit_work_items")).properties as Record<
    string,
    { type: string; maxItems: number; description: string; items: Record<string, unknown> }
  >;
  expect(Object.keys(schema(byName("edit_work_items")).properties)).toEqual(["add", "remove"]);
  expect(add).toMatchObject({ type: "array", maxItems: 20 });
  expect(remove).toMatchObject({ type: "array", maxItems: 20, items: { type: "string" } });
  expect(typeof add!.description).toBe("string");
  // An item is a ref, or an object with a ref and an optional parent and watch.
  const [text, object] = add!.items.anyOf as {
    type: string;
    required?: string[];
    properties?: Record<string, Record<string, unknown>>;
  }[];
  expect(text).toMatchObject({ type: "string", minLength: 1 });
  expect(object).toMatchObject({ type: "object", required: ["ref"], additionalProperties: false });
  expect(Object.keys(object!.properties!)).toEqual(["ref", "parent", "watch"]);
  expect(object!.properties!.watch).toMatchObject({
    type: "array",
    items: { enum: ["checks", "review", "comment", "merge", "close"] },
    uniqueItems: true,
  });
  expect((object!.properties!.watch!.description as string).length).toBeGreaterThan(0);
});

test("createWorkTools is wired into the plugin next to createPeerTools", () => {
  const source = readFileSync(join(import.meta.dir, "../index.ts"), "utf8");
  expect(source).toContain("...createPeerTools(ctx), ...createWorkTools(ctx)");
});
