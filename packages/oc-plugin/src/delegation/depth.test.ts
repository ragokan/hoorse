import { expect, test } from "bun:test";
import type { ConfigEntry } from "@opencode/client";
import { subagentDepthLimit } from "./depth.js";

function document(experimental?: Record<string, unknown>) {
  return { type: "document", source: "test", info: { experimental } } as unknown as ConfigEntry;
}

test("an unset depth limit is 1", () => {
  expect(subagentDepthLimit([])).toBe(1);
  expect(subagentDepthLimit([document(), document({ todo: true })])).toBe(1);
  expect(
    subagentDepthLimit([{ type: "directory", source: "test" } as unknown as ConfigEntry]),
  ).toBe(1);
});

test("the last document that sets the limit wins, even when a later one sets other keys", () => {
  expect(subagentDepthLimit([document({ subagent_depth: 3 })])).toBe(3);
  expect(subagentDepthLimit([document({ subagent_depth: 3 }), document({ todo: true })])).toBe(3);
  expect(
    subagentDepthLimit([
      document({ subagent_depth: 3 }),
      document({ subagent_depth: 2, todo: true }),
      document({ full_codemode: true }),
    ]),
  ).toBe(2);
  // A lower later value is honored; so is an explicit 0.
  expect(
    subagentDepthLimit([document({ subagent_depth: 8 }), document({ subagent_depth: 1 })]),
  ).toBe(1);
  expect(
    subagentDepthLimit([document({ subagent_depth: 8 }), document({ subagent_depth: 0 })]),
  ).toBe(0);
});
