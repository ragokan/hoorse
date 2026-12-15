import { expect, test } from "bun:test";
import { nativeRegistrationFile } from "./external.js";

// OpenCode 2.4.3 registers under ~/.local/state when XDG_STATE_HOME is empty. Reading a relative
// "opencode/service.json" would miss the service.
test.each([
  ["set", { HOME: "/home/u", XDG_STATE_HOME: "/state" }, "/state"],
  ["unset", { HOME: "/home/u" }, "/home/u/.local/state"],
  ["empty", { HOME: "/home/u", XDG_STATE_HOME: "" }, "/home/u/.local/state"],
])(
  "the native registration follows OpenCode when XDG_STATE_HOME is %s",
  (_case, environment, root) => {
    expect(nativeRegistrationFile(environment)).toBe(`${root}/opencode/service.json`);
  },
);

test("tests still have to supply the native state root", () => {
  for (const environment of [{ NODE_ENV: "test" }, { NODE_ENV: "test", XDG_STATE_HOME: "" }])
    expect(() => nativeRegistrationFile(environment)).toThrow("Tests must supply");
});
