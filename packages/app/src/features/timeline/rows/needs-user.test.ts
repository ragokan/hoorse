// The Attention block's input (INTERFACES.md sections 4 and 9.6): a needs_user call shows its block once its
// input reads, a title in a complete JSON object; a call still streaming its JSON keeps its generic row.
//   nsh test src/features/timeline/rows/needs-user.test.ts
import { describe, expect, test } from "nsh/test";
import { needsUserContent } from "./needs-user";

describe("needs_user input", () => {
  test("a call still streaming its JSON has no title to read until the object is complete", () => {
    expect(needsUserContent("needs_user", { type: "unknown", input: '{"title":"Pick the adm', output: null })).toBeUndefined();
    expect(needsUserContent("needs_user", { type: "unknown", input: '{"title":"Pick the admin route slug","detail":"`/admin', output: null })).toBeUndefined();
    expect(needsUserContent("needs_user", { type: "unknown", input: '{"title":"Pick the admin route slug"}', output: null })).toEqual({
      title: "Pick the admin route slug",
    });
  });

  test("the title and detail come from the agent's input or the orchestrator's arguments", () => {
    expect(needsUserContent("needs_user", { type: "unknown", input: { title: " Approve the deploy ", detail: "Run it." }, output: null })).toEqual({
      title: "Approve the deploy",
      detail: "Run it.",
    });
    expect(needsUserContent("needs_user", undefined, { title: "Confirm the release branch", detail: "   " })).toEqual({
      title: "Confirm the release branch",
    });
  });

  test("a call that is not needs_user, or has no title, is not a block", () => {
    expect(needsUserContent("edit_work_items", undefined, { title: "Not a need" })).toBeUndefined();
    expect(needsUserContent("NEEDS_USER", undefined, { title: "Case-insensitive name" })).toEqual({ title: "Case-insensitive name" });
    expect(needsUserContent("needs_user", undefined, { title: "   " })).toBeUndefined();
    expect(needsUserContent("needs_user", undefined, { detail: "No title" })).toBeUndefined();
  });
});
