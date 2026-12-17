import { expect, test } from "bun:test";
import { openCodeRpcMethods } from "./opencode-rpc-methods.js";
import { readWork, WORK_KEY } from "./work.js";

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

test("the app reads the plugin's record through the protocol package", () => {
  const record = { v: 1 as const, sessionID: "ses_a", rev: 2, links: [], needs: [] };
  expect(readWork({ id: "ses_a", metadata: { [WORK_KEY]: record } })).toEqual(record);
  expect(readWork({ id: "ses_b", metadata: { [WORK_KEY]: record } })).toBeNull();
});
