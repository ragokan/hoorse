import { expect, test } from "bun:test";
import { openCodeRpcMethods } from "./opencode-rpc-methods.js";

test("work.state is a control-folder read an app with session.read may call", () => {
  expect(openCodeRpcMethods["work.state"]).toEqual({
    permissions: ["session.read"],
    folder: "control",
    timeoutMs: 30_000,
  });
});

test("work.search and work.resolve are control-folder reads, so an app with session.read may call them and a write-only one may not", () => {
  expect(openCodeRpcMethods["work.search"]).toEqual({
    permissions: ["session.read"],
    folder: "control",
    timeoutMs: 20_000,
  });
  expect(openCodeRpcMethods["work.resolve"]).toEqual({
    permissions: ["session.read"],
    folder: "control",
    timeoutMs: 10_000,
  });
});
