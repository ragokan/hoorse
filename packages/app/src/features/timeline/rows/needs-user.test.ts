// The Attention block's input (INTERFACES.md sections 4 and 9.6): a needs_user call shows its block once its
// input reads, a title in a complete JSON object; a call still streaming its JSON keeps its generic row.
//   nsh test src/features/timeline/rows/needs-user.test.ts
import { describe, expect, test } from "nsh/test";
import type { ToolCallDetail } from "../../../core/index";
import { needsUserContent, resolvedLine } from "./needs-user";

const unknownInput = (input: unknown): ToolCallDetail => ({ type: "unknown", input, output: null });

describe("needs_user input", () => {
  test("a call still streaming its JSON has no title to read until the object is complete", () => {
    expect(needsUserContent("needs_user", { type: "unknown", input: '{"title":"Pick the adm', output: null })).toBeUndefined();
    expect(needsUserContent("needs_user", { type: "unknown", input: '{"title":"Pick the admin route slug","detail":"`/admin', output: null })).toBeUndefined();
    expect(needsUserContent("needs_user", { type: "unknown", input: '{"title":"Pick the admin route slug"}', output: null })).toEqual({
      title: "Pick the admin route slug",
    });
  });

  test("the title and detail come from the call's input", () => {
    expect(needsUserContent("needs_user", { type: "unknown", input: { title: " Approve the deploy ", detail: "Run it." }, output: null })).toEqual({
      title: "Approve the deploy",
      detail: "Run it.",
    });
    expect(needsUserContent("needs_user", unknownInput({ title: "Confirm the release branch", detail: "   " }))).toEqual({
      title: "Confirm the release branch",
    });
  });

  test("a call that is not needs_user, or has no title, is not a block", () => {
    expect(needsUserContent("edit_work_items", unknownInput({ title: "Not a need" }))).toBeUndefined();
    expect(needsUserContent("NEEDS_USER", unknownInput({ title: "Case-insensitive name" }))).toEqual({ title: "Case-insensitive name" });
    expect(needsUserContent("needs_user", unknownInput({ title: "   " }))).toBeUndefined();
    expect(needsUserContent("needs_user", unknownInput({ detail: "No title" }))).toBeUndefined();
  });
});

describe("needs_user block controls", () => {
  test("the item's id comes from the finished call's result, and is absent while it runs or when the result has none", () => {
    expect(needsUserContent("needs_user", { type: "unknown", input: { title: "Approve the deploy" }, output: '{"id":"need_ab12"}' })).toEqual({
      title: "Approve the deploy",
      id: "need_ab12",
    });
    expect(needsUserContent("needs_user", { type: "unknown", input: { title: "Approve the deploy" }, output: null })).toEqual({ title: "Approve the deploy" });
    expect(needsUserContent("needs_user", { type: "unknown", input: { title: "Approve the deploy" }, output: "Refused: empty title" })).toEqual({
      title: "Approve the deploy",
    });
  });

  test("the resolved line says what the user did, or just that it is resolved", () => {
    expect(resolvedLine({ kind: "resolved", outcome: { kind: "answered", text: "Done" } })).toBe("Answered: Done");
    expect(resolvedLine({ kind: "resolved", outcome: { kind: "resolved" } })).toBe("Resolved by you");
    expect(resolvedLine({ kind: "resolved" })).toBe("Resolved");
  });
});
