// Every tunnel call a member could name has a row (member-requests.ts): a new one is classified before it ships.
import { expect, test } from "bun:test";
import { openCodeRoutes } from "@hoorse/protocol/opencode-routes";
import { openCodeRpcMethods } from "@hoorse/protocol/opencode-rpc-methods";
import { MEMBER_CALLS, memberRules } from "./member-requests";

test("every OpenCode route and plugin method is classified for members", () => {
  const operations = [
    // `rpc.call` is every plugin method's route; each method is named on its own.
    ...openCodeRoutes.map((route) => route.operation).filter((name) => name !== "rpc.call"),
    ...Object.keys(openCodeRpcMethods).map((name) => `rpc.${name}`),
  ];
  expect(Object.keys(MEMBER_CALLS).toSorted()).toEqual(operations.toSorted());
});

test("a call without a row is refused", () => {
  const rules = memberRules(() => new Set(), "/uploads");
  for (const operation of ["terminal.create", "rpc.something.new", "constructor", "toString"])
    expect(rules.allowsCall(operation, null)).toBe(false);
});
