import { describe, expect, test } from "nsh/test";
import { composerErrorMessage } from "./error-message";

describe("composerErrorMessage", () => {
  const withUserMessage = Object.assign(new Error("full message"), { userMessage: "short" });
  const cases: [string, unknown, string][] = [
    ["an Error with a userMessage still gives its full message", withUserMessage, "full message"],
    ["a string passes through", "oops", "oops"],
  ];
  for (const [name, input, expected] of cases) {
    test(name, () => {
      expect(composerErrorMessage(input)).toBe(expected);
    });
  }
});
