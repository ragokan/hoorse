import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { standIn } from "../../test-utils/stand-in";
import { object, string } from "../delegation/values.js";
import { createWorkTools, WORK_TOOL_NAMES } from "./tools.js";

const ctx = standIn<Plugin.Context>({
  location: { directory: "/tmp/does-not-exist" },
  agent: { list: async () => [] },
});

const TOOLS = createWorkTools(ctx);
const byName = (name: string) => TOOLS.find((tool) => tool.name === name)!;
const schema = (tool: (typeof TOOLS)[number]) => object(tool.input);

test("createWorkTools exposes the three direct tools with their descriptions", () => {
  expect(TOOLS.map((tool) => tool.name)).toEqual([
    "needs_user",
    "needs_user_done",
    "edit_work_items",
  ]);
  expect(TOOLS.map((tool) => tool.name)).toEqual([...WORK_TOOL_NAMES]);
  for (const tool of TOOLS) expect(tool.options).toEqual({ codemode: false });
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
  expect(description.length).toBeLessThan(760);
  const properties = object(schema(byName("edit_work_items")).properties);
  const add = object(properties.add);
  const remove = properties.remove;
  expect(Object.keys(properties)).toEqual(["add", "remove"]);
  expect(add).toMatchObject({ type: "array", maxItems: 20 });
  expect(remove).toMatchObject({ type: "array", maxItems: 20, items: { type: "string" } });
  expect(typeof add.description).toBe("string");
  // An item is a ref, or an object with a ref and an optional parent and watch.
  const options = object(add.items).anyOf;
  if (!Array.isArray(options)) throw new Error("Missing add alternatives");
  const [text, item] = options;
  const fields = object(object(item).properties);
  const watch = object(fields.watch);
  expect(text).toMatchObject({ type: "string", minLength: 1 });
  expect(item).toMatchObject({ type: "object", required: ["ref"], additionalProperties: false });
  expect(Object.keys(fields)).toEqual(["ref", "parent", "watch"]);
  expect(watch).toMatchObject({
    type: "array",
    items: { enum: ["checks", "review", "comment", "merge", "close"] },
    uniqueItems: true,
  });
  expect(string(watch.description, "watch description").length).toBeGreaterThan(0);
});
