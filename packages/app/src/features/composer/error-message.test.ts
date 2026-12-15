import { describe, expect, test } from "nsh/test";
import { composerErrorMessage } from "./error-message";

describe("composerErrorMessage", () => {
  const withUserMessage = Object.assign(new Error("full message"), { userMessage: "short" });
  const cases: [string, unknown, string][] = [
    ["a plain Error gives its full message", new Error("full message"), "full message"],
    ["an Error with a userMessage still gives its full message", withUserMessage, "full message"],
    ["an Error with an empty message gives the empty string", new Error(""), ""],
    ["an object with a message is stringified whole", { message: "bad" }, "[object Object]"],
    ["null is stringified", null, "null"],
    ["a string passes through", "oops", "oops"],
  ];
  for (const [name, input, expected] of cases) {
    test(name, () => {
      expect(composerErrorMessage(input)).toBe(expected);
    });
  }
});
